import ExpoModulesCore
import UIKit

public final class LoadingMotionModule: Module {
  public func definition() -> ModuleDefinition {
    Name("LoadingMotion")

    View(PulseView.self) {}
    View(SpinView.self) {}
  }
}

/// Repeats one animation while it is on screen and Reduce Motion is off. The system's render server plays the loop, so
/// the app does nothing per frame. A Reanimated loop commits and mounts the whole view tree every frame, even for a
/// view on a hidden tab.
class RepeatingAnimationView: ExpoView {
  private static let key = "repeat"

  var animation: CAPropertyAnimation { preconditionFailure("Subclasses provide the animation") }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    NotificationCenter.default.addObserver(
      self, selector: #selector(update), name: UIAccessibility.reduceMotionStatusDidChangeNotification, object: nil)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    update()
  }

  @objc private func update() {
    layer.removeAnimation(forKey: Self.key)
    guard window != nil, !UIAccessibility.isReduceMotionEnabled else { return }
    let animation = animation
    animation.repeatCount = .infinity
    // Otherwise the system drops the loop when the app goes to the background, and nothing starts it again.
    animation.isRemovedOnCompletion = false
    layer.add(animation, forKey: Self.key)
  }
}

final class PulseView: RepeatingAnimationView {
  override var animation: CAPropertyAnimation {
    let easeInOut = CAMediaTimingFunction(controlPoints: 0.77, 0, 0.175, 1)
    let pulse = CAKeyframeAnimation(keyPath: "opacity")
    pulse.values = [1, 0.45, 1]
    pulse.timingFunctions = [easeInOut, easeInOut]
    pulse.duration = 1.4
    return pulse
  }
}

final class SpinView: RepeatingAnimationView {
  override var animation: CAPropertyAnimation {
    let turn = CABasicAnimation(keyPath: "transform.rotation.z")
    turn.byValue = 2 * Double.pi
    turn.duration = 0.9
    return turn
  }
}
