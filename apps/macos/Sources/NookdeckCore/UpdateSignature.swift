import Foundation

/// Which signer the in-place update accepts for the new Nookdeck.app (spec: SelfUpdater step 3).
///
/// Up to 0.8.0 the app was signed with a self-signed certificate ("Nookdeck Release Signing") and the updater only accepted
/// an app that met the running app's own designated requirement, so those copies refuse an app signed with Apple
/// Developer ID. From 0.8.1 the updater also accepts the fixed Developer ID requirement below, and nothing else: same
/// identifier, Apple's Developer ID chain, and Nookdeck's team.
public enum UpdateSignature {
    public static let teamID = "7CD83QDQV2"
    public static let appIdentifier = "dev.nookdeck.app"

    /// The designated requirement of a Developer ID build of Nookdeck.app (what `codesign -d -r-` prints for it, without
    /// the comments): Apple anchor, Developer ID intermediate (6.2.6), Developer ID Application leaf (6.1.13), our team.
    public static let developerIDRequirement =
        #"identifier "\#(appIdentifier)" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "\#(teamID)""#

    public enum Refusal: Error, Equatable {
        /// `codesign -d -r-` printed no designated requirement: the running copy is unsigned or unreadable.
        case noRequirement
        /// The running copy is signed ad hoc: its requirement is pinned to one build (a cdhash), so it cannot check a release.
        /// codesign prints such a requirement as an implicit one ("# designated => cdhash H\"...\"").
        case adHoc
    }

    /// The designated requirement in `codesign -d -r- <app>` output ("designated => ..."), nil when there is none.
    public static func designated(inCodesignOutput text: String) -> String? {
        let prefix = "designated => "
        guard let line = text.split(whereSeparator: \.isNewline).first(where: { $0.hasPrefix(prefix) }) else { return nil }
        let req = line.dropFirst(prefix.count).trimmingCharacters(in: .whitespaces)
        return req.isEmpty ? nil : req
    }

    /// The requirement the staged app must satisfy, from the running app's `codesign -d -r-` output: the running app's
    /// own designated requirement, or the Developer ID one. Refused when the running copy is ad hoc or unsigned.
    public static func requirement(runningCodesignOutput text: String) -> Result<String, Refusal> {
        guard let own = designated(inCodesignOutput: text) else {
            return .failure(text.contains("# designated => ") ? .adHoc : .noRequirement)
        }
        if own.contains("cdhash") { return .failure(.adHoc) }
        return .success("(\(own)) or (\(developerIDRequirement))")
    }

    /// The codesign call that checks the staged app: every nested program too (--deep), no loose ends (--strict), and the
    /// requirement above (the leading `=` makes codesign read it as text).
    public static func verifyArguments(requirement: String, app: String) -> [String] {
        ["--verify", "--deep", "--strict", "-R", "=\(requirement)", app]
    }
}
