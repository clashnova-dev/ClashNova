import AVFoundation
import NativeShell
import UIKit

/// The camera screens, for the interface: `app.scan` shows one until it is closed, `app.scanCode`
/// carries each code it reads, and `app.scanClose` closes it once the interface takes a code.
@MainActor
final class ScanBridge {
    private unowned let app: NshAppView
    private unowned let presenter: UIViewController
    private weak var screen: ScanViewController?
    private var closed: CheckedContinuation<Any?, Never>?

    init(app: NshAppView, presenter: UIViewController) {
        self.app = app
        self.presenter = presenter
    }

    func serve() {
        app.handle("app.scan") { [unowned self] data async throws -> Any? in
            let screen = try ScanViewController(
                title: HostArgument.string(data, "title"), hint: HostArgument.string(data, "hint"),
                denied: HostArgument.string(data, "denied"), failed: HostArgument.string(data, "failed"))
            screen.onCode = { [unowned self] code in self.app.send("app.scanCode", code) }
            screen.onClose = { [unowned self] in self.finish() }
            return await withCheckedContinuation { continuation in
                self.finish()
                self.closed = continuation
                self.screen = screen
                self.slide(.fromRight)
                self.presenter.frontmost.present(screen, animated: false)
            }
        }
        app.handle("app.scanClose") { [unowned self] _ in
            self.screen?.close()
            return nil
        }
    }

    private func finish() {
        closed?.resume(returning: nil)
        closed = nil
    }

    /// A push, as Flutter moves to these pages.
    private func slide(_ edge: CATransitionSubtype) {
        let transition = CATransition()
        transition.type = .push
        transition.subtype = edge
        transition.duration = 0.3
        transition.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        presenter.view.window?.layer.add(transition, forKey: kCATransition)
    }
}

extension UIViewController {
    /// The controller to present from: a dialog or sheet of the interface may be up already.
    var frontmost: UIViewController {
        var controller = self
        while let next = controller.presentedViewController, !next.isBeingDismissed { controller = next }
        return controller
    }
}

/// lan_scan_page.dart and scan_subscription_page.dart: a black app bar, the camera behind a 240
/// square and a hint at the bottom.
final class ScanViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var onCode: (String) -> Void = { _ in }
    var onClose: () -> Void = {}

    private let heading: String
    private let hint: String
    private let denied: String
    private let failed: String
    private let camera = AVCaptureSession()
    private let cameraQueue = DispatchQueue(label: "scan.camera")
    private let body = UIView()
    private var preview: AVCaptureVideoPreviewLayer?
    private var last = ""

    init(title: String, hint: String, denied: String, failed: String) {
        heading = title
        self.hint = hint
        self.denied = denied
        self.failed = failed
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        layOut()
        let edge = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(swiped))
        edge.edges = .left
        view.addGestureRecognizer(edge)
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            startCamera()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { granted in
                DispatchQueue.main.async { [weak self] in
                    guard let self else { return }
                    if granted { self.startCamera() } else { self.show(self.denied) }
                }
            }
        default:
            show(denied)
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview?.frame = body.bounds
    }

    func close() {
        let session = camera
        cameraQueue.async { session.stopRunning() }
        let transition = CATransition()
        transition.type = .push
        transition.subtype = .fromLeft
        transition.duration = 0.3
        transition.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        view.window?.layer.add(transition, forKey: kCATransition)
        dismiss(animated: false)
        onClose()
        onClose = {}
    }

    // MARK: - Camera

    private func startCamera() {
        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
              let input = try? AVCaptureDeviceInput(device: device), camera.canAddInput(input)
        else { return show(failed) }
        camera.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard camera.canAddOutput(output) else { return show(failed) }
        camera.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]
        let layer = AVCaptureVideoPreviewLayer(session: camera)
        layer.videoGravity = .resizeAspectFill
        layer.frame = body.bounds
        body.layer.insertSublayer(layer, at: 0)
        preview = layer
        let session = camera
        cameraQueue.async { session.startRunning() }
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        for case let object as AVMetadataMachineReadableCodeObject in objects {
            // The camera reports a code on every frame.
            guard let code = object.stringValue, code != last else { continue }
            last = code
            onCode(code)
        }
    }

    // MARK: - Layout

    private func layOut() {
        let bar = UIView()
        let back = UIButton(type: .system, primaryAction: UIAction { [unowned self] _ in close() })
        back.setImage(Self.backIcon, for: .normal)
        back.tintColor = .white
        back.accessibilityLabel = "Back"
        let title = UILabel()
        title.attributedText = NSAttributedString(string: heading, attributes: [
            .font: UIFont.systemFont(ofSize: 18, weight: .bold),
            .foregroundColor: UIColor.white,
            .kern: -0.1,
        ])
        let frame = UIView()
        frame.layer.borderColor = UIColor.white.cgColor
        frame.layer.borderWidth = 2
        frame.layer.cornerRadius = 8
        frame.isUserInteractionEnabled = false
        let caption = Self.centered(hint, size: 14)
        body.clipsToBounds = true

        for added in [bar, body] { view.addSubview(added) }
        for added in [back, title] { bar.addSubview(added) }
        for added in [frame, caption] { body.addSubview(added) }
        for added in [bar, back, title, body, frame, caption] { added.translatesAutoresizingMaskIntoConstraints = false }
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            bar.topAnchor.constraint(equalTo: safe.topAnchor),
            bar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            bar.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            bar.heightAnchor.constraint(equalToConstant: 56),
            back.leadingAnchor.constraint(equalTo: bar.leadingAnchor),
            back.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
            back.widthAnchor.constraint(equalToConstant: 56),
            back.heightAnchor.constraint(equalToConstant: 56),
            title.leadingAnchor.constraint(equalTo: back.trailingAnchor, constant: 16),
            title.trailingAnchor.constraint(lessThanOrEqualTo: bar.trailingAnchor, constant: -16),
            title.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
            body.topAnchor.constraint(equalTo: bar.bottomAnchor),
            body.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            body.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            body.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            frame.centerXAnchor.constraint(equalTo: body.centerXAnchor),
            frame.centerYAnchor.constraint(equalTo: body.centerYAnchor),
            frame.widthAnchor.constraint(equalToConstant: 240),
            frame.heightAnchor.constraint(equalToConstant: 240),
            caption.leadingAnchor.constraint(equalTo: body.leadingAnchor, constant: 24),
            caption.trailingAnchor.constraint(equalTo: body.trailingAnchor, constant: -24),
            caption.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -36),
        ])
    }

    /// What MobileScanner's error builder shows in place of the picture.
    private func show(_ message: String) {
        let label = Self.centered(message, size: 15)
        label.translatesAutoresizingMaskIntoConstraints = false
        body.insertSubview(label, at: 0)
        NSLayoutConstraint.activate([
            label.centerYAnchor.constraint(equalTo: body.centerYAnchor),
            label.leadingAnchor.constraint(equalTo: body.leadingAnchor, constant: 20),
            label.trailingAnchor.constraint(equalTo: body.trailingAnchor, constant: -20),
        ])
    }

    /// Flutter's default text: line height 1.43 and letter spacing 0.25.
    private static func centered(_ text: String, size: CGFloat) -> UILabel {
        let style = NSMutableParagraphStyle()
        style.alignment = .center
        style.minimumLineHeight = (size * 1.43).rounded()
        style.maximumLineHeight = style.minimumLineHeight
        let label = UILabel()
        label.numberOfLines = 0
        label.attributedText = NSAttributedString(string: text, attributes: [
            .font: UIFont.systemFont(ofSize: size),
            .foregroundColor: UIColor.white,
            .kern: 0.25,
            .paragraphStyle: style,
        ])
        return label
    }

    @objc private func swiped(_ gesture: UIScreenEdgePanGestureRecognizer) {
        if gesture.state == .began { close() }
    }

    /// The `arrow_back_ios_new` of Flutter's back button (src/icons/back-ios.svg).
    private static let backIcon: UIImage = UIGraphicsImageRenderer(size: CGSize(width: 24, height: 24))
        .image { _ in
            let path = UIBezierPath()
            func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }
            path.move(to: point(16.88, 2.86))
            path.addCurve(to: point(15.09, 2.86), controlPoint1: point(16.41, 2.39), controlPoint2: point(15.61, 2.39))
            path.addLine(to: point(6.70, 11.30))
            path.addCurve(to: point(6.70, 12.70), controlPoint1: point(6.33, 11.67), controlPoint2: point(6.33, 12.33))
            path.addLine(to: point(15.09, 21.09))
            path.addCurve(to: point(16.88, 21.09), controlPoint1: point(15.61, 21.61), controlPoint2: point(16.41, 21.61))
            path.addCurve(to: point(16.88, 19.36), controlPoint1: point(17.39, 20.62), controlPoint2: point(17.39, 19.83))
            path.addLine(to: point(9.56, 12.00))
            path.addLine(to: point(16.88, 4.64))
            path.addCurve(to: point(16.88, 2.86), controlPoint1: point(17.39, 4.17), controlPoint2: point(17.39, 3.38))
            path.close()
            UIColor.black.setFill()
            path.fill()
        }
        .withRenderingMode(.alwaysTemplate)
}
