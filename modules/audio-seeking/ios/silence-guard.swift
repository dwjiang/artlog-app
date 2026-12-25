import AVFoundation
import MediaPlayer

/// A guide that ran out of downloaded sound goes on by itself once more arrives. expo-audio stops only players that are
/// sounding, so a call, lost headphones and the headphone button have to stop a silent one here.
final class SilenceGuard {
  private static var owner: UInt8 = 0
  private weak var player: AVPlayer?
  private var notifications: [NSObjectProtocol] = []
  private var rate: NSKeyValueObservation?
  private var button: Any?
  private var startedAt = CACurrentMediaTime()

  static func watch(_ player: AVPlayer) {
    objc_setAssociatedObject(player, &owner, SilenceGuard(player), .OBJC_ASSOCIATION_RETAIN)
  }

  static func unwatch(_ player: AVPlayer) {
    objc_setAssociatedObject(player, &owner, nil, .OBJC_ASSOCIATION_RETAIN)
  }

  private init(_ player: AVPlayer) {
    self.player = player
    let center = NotificationCenter.default
    notifications = [
      center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: nil) { [weak self] in
        let type = $0.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
        if type == AVAudioSession.InterruptionType.began.rawValue { self?.pauseIfSilent() }
      },
      center.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: nil) { [weak self] in
        let reason = $0.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
        if reason == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue { self?.pauseIfSilent() }
      },
    ]
    rate = player.observe(\.rate, options: .old) { [weak self] _, change in
      if change.oldValue == 0 { self?.startedAt = CACurrentMediaTime() }
    }
    button = MPRemoteCommandCenter.shared().togglePlayPauseCommand.addTarget { [weak self] _ in
      let pressedAt = CACurrentMediaTime()
      // expo-audio answers the same press, before or after this. It pauses a sounding player and starts any other, so a
      // player that was already started and still wants to play afterwards was the silent one.
      DispatchQueue.main.async {
        guard let self, let player = self.player, player.rate != 0, pressedAt - self.startedAt > 0.5 else { return }
        player.pause()
      }
      return .success
    }
  }

  deinit {
    notifications.forEach(NotificationCenter.default.removeObserver)
    if let button { MPRemoteCommandCenter.shared().togglePlayPauseCommand.removeTarget(button) }
  }

  private func pauseIfSilent() {
    if player?.timeControlStatus == .waitingToPlayAtSpecifiedRate { player?.pause() }
  }
}
