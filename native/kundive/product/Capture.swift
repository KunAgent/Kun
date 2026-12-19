import ScreenCaptureKit
import CoreImage
import ImageIO
import Vision
import Carbon.HIToolbox

// Only the serial worker waits. Late callbacks never deliver a second result.
private final class Once<T>: @unchecked Sendable {
    private let signal = DispatchSemaphore(value: 0)
    private let lock = NSLock()
    private var result: Result<T, Failure>?

    func finish(_ value: Result<T, Failure>) {
        lock.lock()
        defer { lock.unlock() }
        guard result == nil else { return }
        result = value
        signal.signal()
    }

    func wait(_ timeout: Double) throws -> T {
        guard signal.wait(timeout: .now() + timeout) == .success else {
            finish(.failure(.timeout))
            throw Failure.timeout
        }
        lock.lock()
        defer { lock.unlock() }
        guard let result else { throw Failure.unavailable }
        return try result.get()
    }
}

private final class SingleFrame: NSObject, SCStreamOutput, SCStreamDelegate {
    let output = Once<CVPixelBuffer>()

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        output.finish(.failure(.unavailable))
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sampleBuffer.isValid,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let status = attachments.first?[.status] as? Int, status == SCFrameStatus.complete.rawValue,
              let buffer = sampleBuffer.imageBuffer else { return }
        output.finish(.success(buffer))
    }
}

enum Capture {
    static func windows() throws -> [SCWindow] {
        guard CGPreflightScreenCaptureAccess() else { throw Failure.permissions }
        let reply = Once<[SCWindow]>()
        SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: true) { content, error in
            guard let content, error == nil else { return reply.finish(.failure(.unavailable)) }
            reply.finish(.success(content.windows))
        }
        return try reply.wait(4)
    }

    static func size(_ input: CGSize) -> (Int, Int) {
        let ratio = min(1, 1600 / max(input.width, input.height))
        return (max(1, Int((input.width * ratio).rounded())), max(1, Int((input.height * ratio).rounded())))
    }

    private static func frame(_ window: SCWindow) throws -> CVPixelBuffer {
        guard CGPreflightScreenCaptureAccess() else { throw Failure.permissions }
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let config = SCStreamConfiguration()
        (config.width, config.height) = size(window.frame.size)
        config.scalesToFit = true
        config.showsCursor = false
        config.capturesAudio = false
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.queueDepth = 3
        config.minimumFrameInterval = CMTime(value: 1, timescale: 1)
        if #available(macOS 14, *) { config.ignoreShadowsSingleWindow = true }
        if #available(macOS 14.2, *) { config.includeChildWindows = false }
        let sink = SingleFrame()
        let stream = SCStream(filter: filter, configuration: config, delegate: sink)
        try stream.addStreamOutput(sink, type: .screen, sampleHandlerQueue: DispatchQueue(label: "kundive.frame"))
        stream.startCapture { error in
            if error != nil { sink.output.finish(.failure(.unavailable)) }
        }
        // A start that completes after the deadline must not leave a live stream.
        let buffer: CVPixelBuffer
        do { buffer = try sink.output.wait(5) }
        catch {
            stream.stopCapture { _ in }
            throw error
        }
        let stopped = Once<Void>()
        stream.stopCapture { error in stopped.finish(error == nil ? .success(()) : .failure(.unavailable)) }
        try stopped.wait(2)
        return buffer
    }

    static func image(_ window: SCWindow) throws -> String {
        guard let title = window.title, !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              Policy.safeWindow(title), !IsSecureEventInputEnabled() else { throw Failure.unsafe }
        let pixels = try frame(window)
        let source = CIImage(cvPixelBuffer: pixels)
        guard CGPreflightScreenCaptureAccess(), let image = CIContext().createCGImage(source, from: source.extent) else {
            throw Failure.unavailable
        }
        // On-device safety check, including when no AX summary was requested.
        // Never return or retain any OCR data, nor use it for targeting.
        let scan = VNRecognizeTextRequest()
        scan.recognitionLevel = .accurate
        scan.usesLanguageCorrection = false
        scan.recognitionLanguages = ["en-US", "zh-Hans", "zh-Hant"]
        let codes = VNDetectBarcodesRequest()
        try VNImageRequestHandler(cgImage: image).perform([scan, codes])
        guard let lines = scan.results, lines.count <= 512, let barcodes = codes.results,
              !IsSecureEventInputEnabled() else { throw Failure.unsafe }
        let text = try lines.map { line -> (String, Float) in
            guard let best = line.topCandidates(1).first else { throw Failure.unsafe }
            return (best.string, best.confidence)
        }
        try Policy.checkFrame(text, barcode: !barcodes.isEmpty)
        return try jpeg(image)
    }

    static func jpeg(_ image: CGImage) throws -> String {
        guard image.width <= 4096, image.height <= 4096 else { throw Failure.limit }
        for quality in [0.82, 0.65, 0.45, 0.25] {
            let bytes = NSMutableData()
            guard let sink = CGImageDestinationCreateWithData(bytes, "public.jpeg" as CFString, 1, nil) else { throw Failure.unavailable }
            CGImageDestinationAddImage(sink, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
            guard CGImageDestinationFinalize(sink), bytes.length > 0 else { throw Failure.unavailable }
            if bytes.length <= Policy.maxImageBytes { return (bytes as Data).base64EncodedString() }
        }
        throw Failure.limit
    }
}
