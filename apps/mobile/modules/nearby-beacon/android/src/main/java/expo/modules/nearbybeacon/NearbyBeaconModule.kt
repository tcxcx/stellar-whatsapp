package expo.modules.nearbybeacon

import android.os.Handler
import android.os.Looper
import expo.modules.interfaces.permissions.PermissionsResponseListener
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class NearbyBeaconModule : Module() {
  private var beacon: Beacon? = null

  override fun definition() = ModuleDefinition {
    Name("NearbyBeacon")
    Events("onSighting", "onAccess", "onScanFailed")

    Function("isAllowed") { Beacon.isAllowed(context()) }

    AsyncFunction("requestAccess") { promise: Promise ->
      val permissions = appContext.permissions ?: throw Exceptions.PermissionsModuleNotFound()
      val beacon = beacon()
      permissions.askForPermissions(
        PermissionsResponseListener { promise.resolve(beacon.refresh().value) },
        *Beacon.permissions.toTypedArray()
      )
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("startAdvertising") { uuid: String, promise: Promise ->
      beacon().startAdvertising(uuid) { settle(promise, it) }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("stopAdvertising") {
      beacon?.stopAdvertising()
      Unit
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("startScanning") { promise: Promise ->
      settle(promise, beacon().startScanning())
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("stopScanning") {
      beacon?.stopScanning()
      Unit
    }.runOnQueue(Queues.MAIN)

    OnActivityEntersForeground { beacon?.setForeground(true) }
    OnActivityEntersBackground { beacon?.setForeground(false) }

    OnDestroy {
      Handler(Looper.getMainLooper()).post {
        beacon?.destroy()
        beacon = null
      }
    }
  }

  private fun context() =
    (appContext.reactContext ?: throw Exceptions.ReactContextLost()).applicationContext

  private fun beacon(): Beacon = beacon ?: Beacon(
    context = context(),
    onSighting = { uuid, rssi -> sendEvent("onSighting", mapOf("uuid" to uuid, "rssi" to rssi)) },
    onAccess = { access -> sendEvent("onAccess", mapOf("access" to access.value)) },
    onScanFailed = { sendEvent("onScanFailed", emptyMap<String, Any>()) }
  ).also { beacon = it }

  private fun settle(promise: Promise, failure: BeaconFailure?) {
    if (failure == null) promise.resolve(null) else promise.reject(CodedException(failure.code, failure.message, null))
  }
}
