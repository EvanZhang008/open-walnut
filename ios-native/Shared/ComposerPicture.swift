import SwiftUI

/// A picture attached and not sent yet, in any box that takes pictures: its thumbnail, which a tap
/// opens large, so it can be checked before it is sent (the web's twin does the same). The box's
/// own remove badge goes over it.
struct ComposerPicture<S: Shape>: View {
    let image: SelectedImage
    let size: CGFloat
    let shape: S
    @State private var showViewer = false

    var body: some View {
        Button { showViewer = true } label: {
            Image(uiImage: image.thumbnail)
                .resizable()
                .scaledToFill()
                .frame(width: size, height: size)
                .clipShape(shape)
                // A filled picture is wider than its frame: only what shows takes the tap.
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint("Shows it full screen")
        .fullScreenCover(isPresented: $showViewer) {
            ImageViewer(image: UIImage(data: image.jpegData) ?? image.thumbnail)
        }
    }
}
