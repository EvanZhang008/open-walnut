import SwiftUI
import PhotosUI

/// The app's own ways in and out of `SelectedImage` (Shared/SelectedImage.swift): a Photos pick,
/// and the payloads a send carries.
extension SelectedImage {
    /// Load a picked item, downsample, and JPEG-encode without materializing the
    /// source's full raster. Encodes at 0.8 first and falls back to 0.5.
    static func load(from item: PhotosPickerItem) async -> LoadResult {
        guard let data = try? await item.loadTransferable(type: Data.self) else { return .failed }
        return await Task.detached(priority: .userInitiated) { make(from: data) }.value
    }

    /// From bytes this app encoded and kept on this phone: never dropped, though no preview could be made of them.
    nonisolated static func kept(_ data: Data) -> SelectedImage { SelectedImage(jpegData: data) ?? SelectedImage(jpegData: data, thumbnail: UIImage()) }

    /// Build the upload payloads for a message SEQUENTIALLY, off the MainActor,
    /// under the aggregate byte budget.
    ///
    /// Two problems this fixes: `datas.map { $0.base64EncodedString() }` held
    /// every encoded string alive simultaneously (peak = sum of all of them on
    /// top of the source JPEGs), and nothing enforced a total. Encoding one at a
    /// time keeps the peak at "the payloads kept so far + one in flight", and
    /// the budget check drops the overflow rather than letting the OS kill the
    /// process mid-send. Pick-time budgeting (ComposerBar) is the primary gate;
    /// this is the backstop that also covers failed-bubble retries, which
    /// rebuild from retained bytes and never pass through the picker.
    nonisolated static func buildPayloads(_ datas: [Data]) async -> [ImagePayload] {
        await Task.detached(priority: .userInitiated) {
            var payloads: [ImagePayload] = []
            var used = 0
            for data in datas {
                let cost = base64Length(data)
                guard used + cost <= maxTotalBase64Length else {
                    AppLog.error("chat", "image dropped — over total attachment budget", [
                        "budgetBytes": String(maxTotalBase64Length),
                        "usedBytes": String(used),
                        "imageBytes": String(cost),
                    ])
                    continue
                }
                used += cost
                payloads.append(ImagePayload(data: data.base64EncodedString(), mediaType: "image/jpeg"))
            }
            return payloads
        }.value
    }
}
