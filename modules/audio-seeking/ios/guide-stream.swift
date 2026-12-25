import AVFoundation
import ExpoModulesCore

final class GuideStream: SharedRef<GuideLoader> {}

/// Hands AVPlayer an MP3 out of memory while the app's own download is still filling it. Given the file's address
/// instead, AVPlayer would download it a second time.
final class GuideLoader: NSObject, AVAssetResourceLoaderDelegate {
  private static var owner: UInt8 = 0
  /// Four seconds of sound. A player that has run dry resumes on whatever comes, so smaller pieces would stutter.
  private static let piece = 64_000
  private let length: Int
  // Everything below is used on this queue only.
  private let queue = DispatchQueue(label: "app.artlog.guide-stream")
  private var data = Data()
  /// How much of `data` the player may read.
  private var released = 0
  private var waiting: [AVAssetResourceLoadingRequest] = []
  private var closed = false

  init(length: Int) {
    self.length = length
  }

  func append(_ bytes: Data) {
    queue.async {
      guard !self.closed else { return }
      self.data.append(bytes)
      let count = self.data.count
      if count >= self.length || count - self.released >= Self.piece {
        return self.release()
      }
      // With the signal gone, the player is better off with the last few seconds than without.
      self.queue.asyncAfter(deadline: .now() + 5) {
        if self.data.count == count { self.release() }
      }
    }
  }

  /// Lets go of the sound at once. This object and its player stay until JavaScript collects them, many guides later.
  func close() {
    queue.async {
      self.closed = true
      self.waiting = []
      self.released = 0
      self.data = Data()
    }
  }

  func makeItem() -> AVPlayerItem {
    // A scheme AVFoundation cannot load itself is what sends its requests here.
    let asset = AVURLAsset(url: URL(string: "artlog-guide://guide.mp3")!)
    asset.resourceLoader.setDelegate(self, queue: queue)
    // The asset holds its delegate weakly, and JavaScript may drop this object while the guide plays.
    objc_setAssociatedObject(asset, &Self.owner, self, .OBJC_ASSOCIATION_RETAIN)
    return AVPlayerItem(asset: asset, automaticallyLoadedAssetKeys: [.tracks, .duration])
  }

  func resourceLoader(
    _ resourceLoader: AVAssetResourceLoader,
    shouldWaitForLoadingOfRequestedResource request: AVAssetResourceLoadingRequest
  ) -> Bool {
    if let information = request.contentInformationRequest {
      information.contentType = AVFileType.mp3.rawValue
      information.contentLength = Int64(length)
      information.isByteRangeAccessSupported = true
    }
    waiting.append(request)
    serve()
    return true
  }

  func resourceLoader(_ resourceLoader: AVAssetResourceLoader, didCancel request: AVAssetResourceLoadingRequest) {
    waiting.removeAll { $0 === request }
  }

  private func release() {
    released = data.count
    serve()
  }

  /// Answers each request as far as the player may read; the rest follows as it arrives.
  private func serve() {
    waiting.removeAll { request in
      if let wanted = request.dataRequest {
        let end = wanted.requestsAllDataToEndOfResource
          ? length : min(length, Int(wanted.requestedOffset) + wanted.requestedLength)
        let next = Int(wanted.currentOffset)
        let ready = min(end, released)
        if next < ready {
          wanted.respond(with: data.subdata(in: next..<ready))
        }
        guard ready == end else { return false }
      }
      request.finishLoading()
      return true
    }
  }
}
