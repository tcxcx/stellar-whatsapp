package expo.modules.nearbybeacon

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.Build
import android.os.ParcelUuid
import android.util.Log
import java.util.UUID

enum class BeaconAccess(val value: String, val failure: BeaconFailure?) {
  READY("ready", null),
  DENIED("denied", BeaconFailure.DENIED),
  OFF("off", BeaconFailure.OFF),
  UNSUPPORTED("unsupported", BeaconFailure.UNSUPPORTED)
}

enum class BeaconFailure(val code: String, val message: String) {
  BAD_UUID("ERR_BEACON_BAD_UUID", "The beacon UUID is malformed or has the wrong prefix"),
  DENIED("ERR_BEACON_DENIED", "Bluetooth permission is not granted"),
  OFF("ERR_BEACON_OFF", "Bluetooth is turned off"),
  UNSUPPORTED("ERR_BEACON_UNSUPPORTED", "This device does not support the Bluetooth Low Energy role"),
  LOCATION_OFF("ERR_BEACON_LOCATION_OFF", "Android 11 and older need location turned on to scan"),
  STOPPED("ERR_BEACON_STOPPED", "Advertising was stopped or replaced before it began"),
  FAILED("ERR_BEACON_FAILED", "The system refused to start advertising")
}

/** Holds what the caller wants and reconciles the radio to it in [sync]. Main thread only. */
@SuppressLint("MissingPermission")
class Beacon(
  private val context: Context,
  private val onSighting: (uuid: String, rssi: Int) -> Unit,
  private val onAccess: (BeaconAccess) -> Unit,
  private val onScanFailed: () -> Unit
) {
  private val adapter: BluetoothAdapter? =
    context.getSystemService(BluetoothManager::class.java)?.adapter

  private var isForeground = true
  private var wantedUuid: UUID? = null
  private var wantsScan = false

  private var onAir: Broadcast? = null
  private var scan: ScanCallback? = null
  private var lastAccess: BeaconAccess? = null
  private var awaitingAdvertising = emptyList<(BeaconFailure?) -> Unit>()

  private val radioChanges = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      refresh()
    }
  }

  init {
    context.registerReceiver(radioChanges, IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED))
  }

  fun refresh(): BeaconAccess {
    val access = readAccess()
    if (access != lastAccess) {
      lastAccess = access
      onAccess(access)
    }
    access.failure?.let(::failAdvertising)
    sync()
    return access
  }

  fun startAdvertising(uuid: String, done: (BeaconFailure?) -> Unit) {
    val parsed = parse(uuid) ?: return done(BeaconFailure.BAD_UUID)
    readAccess().failure?.let { return done(it) }
    if (parsed != wantedUuid) settleAdvertising(BeaconFailure.STOPPED)
    wantedUuid = parsed
    awaitingAdvertising += done
    sync()
  }

  fun stopAdvertising() {
    wantedUuid = null
    settleAdvertising(BeaconFailure.STOPPED)
    sync()
  }

  fun startScanning(): BeaconFailure? {
    readAccess().failure?.let { return it }
    if (!isLocationReadyForScan()) return BeaconFailure.LOCATION_OFF
    wantsScan = true
    sync()
    return null
  }

  fun stopScanning() {
    wantsScan = false
    sync()
  }

  fun setForeground(value: Boolean) {
    isForeground = value
    refresh()
  }

  fun destroy() {
    context.unregisterReceiver(radioChanges)
    wantsScan = false
    stopAdvertising()
  }

  private fun readAccess(): BeaconAccess = when {
    adapter == null ||
      !context.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE) -> BeaconAccess.UNSUPPORTED
    !isAllowed(context) -> BeaconAccess.DENIED
    !adapter.isEnabled -> BeaconAccess.OFF
    else -> BeaconAccess.READY
  }

  private fun isLocationReadyForScan(): Boolean {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) return true
    val location = context.getSystemService(LocationManager::class.java) ?: return false
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      location.isLocationEnabled
    } else {
      location.isProviderEnabled(LocationManager.GPS_PROVIDER) ||
        location.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
    }
  }

  private fun sync() {
    if (readAccess() != BeaconAccess.READY) {
      onAir = null
      scan = null
      return
    }
    try {
      syncScan()
      syncAdvertising()
    } catch (_: IllegalStateException) {
      // Bluetooth went off after the check above. Its state broadcast is on the way and calls refresh.
      onAir = null
      scan = null
    }
  }

  private fun syncScan() {
    val scanner = adapter?.bluetoothLeScanner ?: return
    val current = scan
    if (isForeground && wantsScan) {
      if (current != null) return
      val next = Listener()
      scan = next
      scanner.startScan(listOf(prefixFilter), scanSettings, next)
    } else if (current != null) {
      scan = null
      scanner.stopScan(current)
    }
  }

  private fun syncAdvertising() {
    val target = wantedUuid.takeIf { isForeground }
    val current = onAir
    if (current?.uuid == target) {
      if (current?.confirmed == true) settleAdvertising(null)
      return
    }
    val advertiser = adapter?.bluetoothLeAdvertiser
      ?: return failAdvertising(BeaconFailure.UNSUPPORTED)
    onAir = null
    if (current != null) advertiser.stopAdvertising(current)
    if (target != null) {
      val next = Broadcast(target)
      onAir = next
      val data = AdvertiseData.Builder()
        .setIncludeDeviceName(false)
        .setIncludeTxPowerLevel(false)
        .addServiceUuid(ParcelUuid(target))
        .build()
      advertiser.startAdvertising(advertiseSettings, data, next)
    }
  }

  private fun settleAdvertising(failure: BeaconFailure?) {
    val waiting = awaitingAdvertising
    awaitingAdvertising = emptyList()
    waiting.forEach { it(failure) }
  }

  /** A rejected start must not come back to life later. A confirmed one resumes with the radio. */
  private fun failAdvertising(failure: BeaconFailure) {
    if (awaitingAdvertising.isEmpty()) return
    wantedUuid = null
    settleAdvertising(failure)
  }

  private inner class Broadcast(val uuid: UUID) : AdvertiseCallback() {
    var confirmed = false

    override fun onStartSuccess(settingsInEffect: AdvertiseSettings?) {
      if (onAir !== this) return
      confirmed = true
      settleAdvertising(null)
    }

    override fun onStartFailure(errorCode: Int) {
      Log.w(TAG, "Advertising failed with code $errorCode")
      if (onAir !== this) return
      onAir = null
      wantedUuid = null
      settleAdvertising(
        if (errorCode == ADVERTISE_FAILED_FEATURE_UNSUPPORTED) BeaconFailure.UNSUPPORTED else BeaconFailure.FAILED
      )
    }
  }

  private inner class Listener : ScanCallback() {
    override fun onScanResult(callbackType: Int, result: ScanResult) {
      if (scan !== this || result.rssi == RSSI_UNAVAILABLE) return
      result.scanRecord?.serviceUuids?.forEach {
        val uuid = it.uuid.toString().uppercase()
        if (uuid.startsWith(PREFIX)) onSighting(uuid, result.rssi)
      }
    }

    override fun onScanFailed(errorCode: Int) {
      Log.w(TAG, "Scanning failed with code $errorCode")
      if (scan !== this) return
      scan = null
      wantsScan = false
      onScanFailed()
    }
  }

  companion object {
    private const val TAG = "NearbyBeacon"
    /** The fourth byte says what kind of signal it is, and JavaScript reads that. */
    private const val PREFIX = "504153"
    private const val RSSI_UNAVAILABLE = 127
    private val canonicalUuid = Regex("[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}")

    val permissions: List<String> =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        listOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_ADVERTISE)
      } else {
        listOf(Manifest.permission.ACCESS_FINE_LOCATION)
      }

    private val prefixFilter: ScanFilter = ScanFilter.Builder()
      .setServiceUuid(
        ParcelUuid.fromString("${PREFIX}00-0000-0000-0000-000000000000"),
        ParcelUuid.fromString("ffffff00-0000-0000-0000-000000000000")
      )
      .build()

    private val scanSettings: ScanSettings = ScanSettings.Builder()
      .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
      .setCallbackType(ScanSettings.CALLBACK_TYPE_ALL_MATCHES)
      .setReportDelay(0)
      .build()

    private val advertiseSettings: AdvertiseSettings = AdvertiseSettings.Builder()
      .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
      .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_MEDIUM)
      .setConnectable(false)
      .build()

    fun isAllowed(context: Context): Boolean =
      permissions.all { context.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }

    /** [UUID.fromString] accepts short groups, so the shape is checked first. */
    private fun parse(uuid: String): UUID? =
      uuid.takeIf { canonicalUuid.matches(it) && it.startsWith(PREFIX) }?.let(UUID::fromString)
  }
}
