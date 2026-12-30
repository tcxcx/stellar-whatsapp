import CoreBluetooth

enum BeaconAccess: String {
  case ready, denied, off, unsupported

  init?(_ state: CBManagerState) {
    switch state {
    case .poweredOn: self = .ready
    case .poweredOff: self = .off
    case .unauthorized: self = .denied
    case .unsupported: self = .unsupported
    case .unknown, .resetting: return nil
    @unknown default: return nil
    }
  }

  var failure: BeaconFailure? {
    switch self {
    case .ready: return nil
    case .denied: return .denied
    case .off: return .off
    case .unsupported: return .unsupported
    }
  }
}

enum BeaconFailure: String, Error {
  case badUuid = "ERR_BEACON_BAD_UUID"
  case notReady = "ERR_BEACON_NOT_READY"
  case denied = "ERR_BEACON_DENIED"
  case off = "ERR_BEACON_OFF"
  case unsupported = "ERR_BEACON_UNSUPPORTED"
  case stopped = "ERR_BEACON_STOPPED"
  case failed = "ERR_BEACON_FAILED"

  var message: String {
    switch self {
    case .badUuid: return "The beacon UUID is malformed or has the wrong prefix"
    case .notReady: return "Call requestAccess and wait for it before starting"
    case .denied: return "Bluetooth permission is not granted"
    case .off: return "Bluetooth is turned off"
    case .unsupported: return "This device does not support Bluetooth Low Energy"
    case .stopped: return "Advertising was stopped or replaced before it began"
    case .failed: return "The system refused to start advertising"
    }
  }
}

/// Holds what the caller wants and reconciles the radio to it in `sync`. Main thread only.
final class Beacon: NSObject {
  typealias Completion = (BeaconFailure?) -> Void

  /// The fourth byte says what kind of signal it is, and JavaScript reads that.
  private static let prefix = "504153"
  private static let rssiUnavailable = 127

  var onSighting: ((_ uuid: String, _ rssi: Int) -> Void)?
  var onAccess: ((BeaconAccess) -> Void)?

  private var central: CBCentralManager?
  private var peripheral: CBPeripheralManager?

  private var isForeground = true
  private var wantedUuid: CBUUID?
  private var wantsScan = false

  private var onAir: CBUUID?
  private var lastAccess: BeaconAccess?
  private var awaitingAccess: [(BeaconAccess) -> Void] = []
  private var awaitingAdvertising: [Completion] = []

  /// Never prompts. False also covers a person who has not been asked yet.
  static var isAllowed: Bool { CBManager.authorization == .allowedAlways }

  /// Creating the managers is what shows the permission prompt, so nothing else may create them.
  func requestAccess(_ completion: @escaping (BeaconAccess) -> Void) {
    awaitingAccess.append(completion)
    if central == nil {
      central = CBCentralManager(
        delegate: self, queue: .main, options: [CBCentralManagerOptionShowPowerAlertKey: false])
      peripheral = CBPeripheralManager(
        delegate: self, queue: .main, options: [CBPeripheralManagerOptionShowPowerAlertKey: false])
    }
    refresh()
  }

  func startAdvertising(_ uuid: String, _ completion: @escaping Completion) {
    guard let parsed = UUID(uuidString: uuid), parsed.uuidString.hasPrefix(Self.prefix) else {
      return completion(.badUuid)
    }
    if let blocked { return completion(blocked) }
    let wanted = CBUUID(nsuuid: parsed)
    if wanted != wantedUuid { settleAdvertising(.stopped) }
    wantedUuid = wanted
    awaitingAdvertising.append(completion)
    sync()
  }

  func stopAdvertising() {
    wantedUuid = nil
    settleAdvertising(.stopped)
    sync()
  }

  func startScanning(_ completion: Completion) {
    if let blocked { return completion(blocked) }
    wantsScan = true
    sync()
    completion(nil)
  }

  func stopScanning() {
    wantsScan = false
    sync()
  }

  /// Also re-reads access: answering the permission prompt does not always change the manager state.
  func setForeground(_ value: Bool) {
    isForeground = value
    refresh()
  }

  func destroy() {
    wantsScan = false
    stopAdvertising()
    onSighting = nil
    onAccess = nil
    central?.delegate = nil
    peripheral?.delegate = nil
    central = nil
    peripheral = nil
  }

  private var access: BeaconAccess? {
    guard let central, let peripheral, CBManager.authorization != .notDetermined,
      let scanner = BeaconAccess(central.state), let advertiser = BeaconAccess(peripheral.state)
    else { return nil }
    return scanner == .ready ? advertiser : scanner
  }

  private var blocked: BeaconFailure? {
    guard let access else { return .notReady }
    return access.failure
  }

  private func refresh() {
    if let access {
      if access != lastAccess {
        lastAccess = access
        onAccess?(access)
      }
      let waiting = awaitingAccess
      awaitingAccess = []
      waiting.forEach { $0(access) }
      if let failure = access.failure { failAdvertising(failure) }
    }
    sync()
  }

  private func sync() {
    guard access == .ready, let central, let peripheral else {
      onAir = nil
      return
    }

    if isForeground && wantsScan {
      central.scanForPeripherals(
        withServices: nil, options: [CBCentralManagerScanOptionAllowDuplicatesKey: true])
    } else if central.isScanning {
      central.stopScan()
    }

    let target = isForeground ? wantedUuid : nil
    if target != onAir {
      if onAir != nil { peripheral.stopAdvertising() }
      onAir = target
      if let target {
        peripheral.startAdvertising([CBAdvertisementDataServiceUUIDsKey: [target]])
      }
    } else if target != nil && peripheral.isAdvertising {
      settleAdvertising(nil)
    }
  }

  private func settleAdvertising(_ failure: BeaconFailure?) {
    let waiting = awaitingAdvertising
    awaitingAdvertising = []
    waiting.forEach { $0(failure) }
  }

  /// A rejected start must not come back to life later. A confirmed one resumes with the radio.
  private func failAdvertising(_ failure: BeaconFailure) {
    guard !awaitingAdvertising.isEmpty else { return }
    wantedUuid = nil
    settleAdvertising(failure)
  }
}

extension Beacon: CBCentralManagerDelegate {
  func centralManagerDidUpdateState(_ central: CBCentralManager) {
    refresh()
  }

  func centralManager(
    _ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
    advertisementData: [String: Any], rssi RSSI: NSNumber
  ) {
    let rssi = RSSI.intValue
    guard rssi != Self.rssiUnavailable,
      let services = advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID]
    else { return }
    for service in services where service.data.count == 16 {
      let uuid = service.uuidString.uppercased()
      if uuid.hasPrefix(Self.prefix) { onSighting?(uuid, rssi) }
    }
  }
}

extension Beacon: CBPeripheralManagerDelegate {
  func peripheralManagerDidUpdateState(_ peripheral: CBPeripheralManager) {
    refresh()
  }

  func peripheralManagerDidStartAdvertising(_ peripheral: CBPeripheralManager, error: Error?) {
    guard onAir != nil else { return }
    if error == nil {
      settleAdvertising(nil)
    } else {
      onAir = nil
      wantedUuid = nil
      settleAdvertising(.failed)
    }
  }
}
