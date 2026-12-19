import Foundation
import ApplicationServices
import AVFoundation

struct ProbeError: Error {
    let code: String
    init(_ code: String) { self.code = code }
}

func require(_ ok: Bool, _ reason: String) throws {
    if !ok { throw ProbeError(reason) }
}

enum Permission: String, CaseIterable {
    case screen, accessibility, input, microphone
}

func preflight() -> [String: Any] {
    ["screen": CGPreflightScreenCaptureAccess(), "accessibility": AXIsProcessTrusted(),
     "input": CGPreflightListenEventAccess(), "microphone": AVCaptureDevice.authorizationStatus(for: .audio).rawValue]
}

// Closed grammar, no environment switches, no bulk request. Tested without invoking the OS.
func manualSelection(_ args: [String]) -> Permission? {
    guard args.count == 3, args[0] == "--request", args[2] == "--confirm-system-dialog" else { return nil }
    return Permission(rawValue: args[1])
}

func testSelection() throws -> Int {
    let invalid = [[], ["--request", "input"], ["--request", "all", "--confirm-system-dialog"],
                   ["--request", "screen", "--confirm-system-dialog", "input"]]
    try require(invalid.allSatisfy { manualSelection($0) == nil }, "unguarded-prompt")
    for item in Permission.allCases {
        try require(manualSelection(["--request", item.rawValue, "--confirm-system-dialog"]) == item, "manual-selection")
    }
    return invalid.count + Permission.allCases.count
}

#if MANUAL_PERMISSION
// Not linked into either executable in normal smoke runs. A returned Bool is not proof of a lasting grant.
@MainActor func requestOnce(_ item: Permission) async -> Bool {
    switch item {
    case .screen: return CGRequestScreenCaptureAccess()
    case .accessibility:
        return AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
    case .input: return CGRequestListenEventAccess()
    case .microphone: return await AVCaptureDevice.requestAccess(for: .audio)
    }
}
#endif
