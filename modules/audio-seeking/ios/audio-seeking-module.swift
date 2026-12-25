import AVFoundation
import ExpoModulesCore

public class AudioSeekingModule: Module {
  public func definition() -> ModuleDefinition {
    Name("AudioSeeking")

    Function("seekableDuration") { (player: SharedRef<AVPlayer>) -> Double in
      // Narration uses EVENT playlists: one continuous range starting at zero.
      guard let range = player.ref.currentItem?.seekableTimeRanges.first?.timeRangeValue,
        range.start == .zero else { return 0 }
      let end = CMTimeRangeGetEnd(range).seconds
      return end.isFinite ? max(0, end) : 0
    }

    Class(GuideStream.self) {
      Constructor { (length: Int) -> GuideStream in
        GuideStream(GuideLoader(length: length))
      }

      Function("append") { (stream: GuideStream, bytes: Data) in
        stream.ref.append(bytes)
      }

      Function("attach") { (stream: GuideStream, player: SharedRef<AVPlayer>) in
        player.ref.replaceCurrentItem(with: stream.ref.makeItem())
        SilenceGuard.watch(player.ref)
      }

      Function("detach") { (stream: GuideStream, player: SharedRef<AVPlayer>) in
        SilenceGuard.unwatch(player.ref)
        player.ref.replaceCurrentItem(with: nil)
        stream.ref.close()
      }
    }
  }
}
