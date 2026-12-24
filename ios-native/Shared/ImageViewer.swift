import SwiftUI

/// Full-screen image viewer: pinch or double-tap zoom, pan when zoomed; a tap anywhere, a drag
/// down or the cross closes it. The gestures are the whole screen's, so beside a small picture they
/// work the same.
struct ImageViewer: View {
    let image: UIImage
    @Environment(\.dismiss) private var dismiss

    @State private var scale: CGFloat = 1
    @State private var lastScale: CGFloat = 1
    @State private var offset: CGSize = .zero
    @State private var lastOffset: CGSize = .zero
    @State private var dismissDrag: CGFloat = 0

    var body: some View {
        ZStack {
            Color.black
                .ignoresSafeArea()
                .opacity(max(0.4, 1 - Double(abs(dismissDrag)) / 400))

            Image(uiImage: image)
                .resizable()
                .aspectRatio(contentMode: .fit)
                .scaleEffect(scale)
                .offset(x: offset.width, y: offset.height + dismissDrag)
                .accessibilityIdentifier("image.viewer")
        }
        .contentShape(Rectangle())
        .gesture(magnification.simultaneously(with: scale > 1.01 ? panGesture : nil))
        .gesture(scale <= 1.01 ? dismissGesture : nil)
        .onTapGesture(count: 2) {
            withAnimation(.snappy) {
                if scale > 1.01 {
                    scale = 1; lastScale = 1; offset = .zero; lastOffset = .zero
                } else {
                    scale = 2.5; lastScale = 2.5
                }
            }
        }
        // After the double tap, which it waits out.
        .onTapGesture { dismiss() }
        .overlay(alignment: .topTrailing) {
            Button {
                dismiss()
            } label: {
                Image(systemName: "xmark.circle.fill")
                    .font(.title)
                    .foregroundStyle(.white.opacity(0.8))
                    .padding()
            }
        }
        .statusBarHidden()
    }

    private var magnification: some Gesture {
        MagnifyGesture()
            .onChanged { value in
                scale = max(1, min(6, lastScale * value.magnification))
            }
            .onEnded { _ in
                lastScale = scale
                if scale <= 1.05 {
                    withAnimation(.snappy) { scale = 1; lastScale = 1; offset = .zero; lastOffset = .zero }
                }
            }
    }

    private var panGesture: some Gesture {
        DragGesture()
            .onChanged { value in
                offset = CGSize(
                    width: lastOffset.width + value.translation.width,
                    height: lastOffset.height + value.translation.height
                )
            }
            .onEnded { _ in lastOffset = offset }
    }

    private var dismissGesture: some Gesture {
        DragGesture()
            .onChanged { value in
                dismissDrag = value.translation.height
            }
            .onEnded { value in
                if abs(value.translation.height) > 120 {
                    dismiss()
                } else {
                    withAnimation(.snappy) { dismissDrag = 0 }
                }
            }
    }
}
