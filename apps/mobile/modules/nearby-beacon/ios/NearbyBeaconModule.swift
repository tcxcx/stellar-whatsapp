import Dispatch
import ExpoModulesCore

public final class NearbyBeaconModule: Module {
  private let beacon = Beacon()

  public func definition() -> ModuleDefinition {
    Name("NearbyBeacon")
    Events("onSighting", "onAccess", "onScanFailed")

    OnCreate {
      beacon.onSighting = { [weak self] uuid, rssi in
        self?.sendEvent("onSighting", ["uuid": uuid, "rssi": rssi])
      }
      beacon.onAccess = { [weak self] access in
        self?.sendEvent("onAccess", ["access": access.rawValue])
      }
    }

    Function("isAllowed") { Beacon.isAllowed }

    AsyncFunction("requestAccess") { (promise: Promise) in
      beacon.requestAccess { promise.resolve($0.rawValue) }
    }.runOnQueue(.main)

    AsyncFunction("startAdvertising") { (uuid: String, promise: Promise) in
      beacon.startAdvertising(uuid) { settle(promise, $0) }
    }.runOnQueue(.main)

    AsyncFunction("stopAdvertising") {
      beacon.stopAdvertising()
    }.runOnQueue(.main)

    AsyncFunction("startScanning") { (promise: Promise) in
      beacon.startScanning { settle(promise, $0) }
    }.runOnQueue(.main)

    AsyncFunction("stopScanning") {
      beacon.stopScanning()
    }.runOnQueue(.main)

    OnAppBecomesActive { beacon.setForeground(true) }
    OnAppEntersBackground { beacon.setForeground(false) }

    OnDestroy {
      let beacon = beacon
      DispatchQueue.main.async { beacon.destroy() }
    }
  }
}

private func settle(_ promise: Promise, _ failure: BeaconFailure?) {
  if let failure {
    promise.reject(failure.rawValue, failure.message)
  } else {
    promise.resolve()
  }
}
