import ExpoModulesCore
import UIKit

public final class WindowRegionsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("WindowRegions")
    View(WindowRegionsView.self) {
      Events("onDivisionChange")
    }
  }
}

final class WindowRegionsView: ExpoView {
  let onDivisionChange = EventDispatcher()
  private var previous = CGRect.zero

  override func layoutSubviews() {
    super.layoutSubviews()
    #if compiler(>=6.4)
    guard #available(iOS 27.1, *) else { return }
    // Reading here makes UIKit invalidate layout when the hinge moves without a resize.
    let division = reservedRegions(kind: .division).first?.frame ?? .zero
    guard previous != division else { return }
    previous = division
    onDivisionChange([
      "x": division.minX, "y": division.minY,
      "width": division.width, "height": division.height
    ])
    #endif
  }
}
