import Security
import XCTest
@testable import NookdeckCore

final class UpdateSignatureTests: XCTestCase {
    /// What `codesign -d -r-` prints for the three kinds of running copy (taken from real bundles).
    let selfSigned = """
    Executable=/Applications/Nookdeck.app/Contents/MacOS/Nookdeck
    designated => identifier "dev.nookdeck.app" and certificate root = H"0b51da47bf63e9b96cc04930c58836bc1ae96525"
    """
    let developerID = """
    Executable=/Applications/Nookdeck.app/Contents/MacOS/Nookdeck
    designated => identifier "dev.nookdeck.app" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] /* exists */ and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = "7CD83QDQV2"
    """
    let adHoc = """
    Executable=/tmp/Nookdeck.app/Contents/MacOS/Nookdeck
    # designated => cdhash H"fa5cbf05a40ac75f69aeb6d55b573dd21fd68a75" or cdhash H"308231594644b89f7024956b5b42773e08b55318"
    """

    /// True when the Security framework compiles the text as a code requirement (what codesign -R does with it).
    func compiles(_ text: String) -> Bool {
        var req: SecRequirement?
        return SecRequirementCreateWithString(text as CFString, [], &req) == errSecSuccess && req != nil
    }

    func testDeveloperIDRequirementIsPinnedToOurIdentifierTeamAndApple() {
        let r = UpdateSignature.developerIDRequirement
        XCTAssertEqual(r, #"identifier "dev.nookdeck.app" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "7CD83QDQV2""#)
        XCTAssertFalse(r.contains(" or "), "the fixed requirement must not widen itself")
        XCTAssertTrue(compiles(r))
    }

    func testDesignatedIsReadFromCodesignOutput() {
        XCTAssertEqual(UpdateSignature.designated(inCodesignOutput: selfSigned), #"identifier "dev.nookdeck.app" and certificate root = H"0b51da47bf63e9b96cc04930c58836bc1ae96525""#)
        XCTAssertNil(UpdateSignature.designated(inCodesignOutput: "code object is not signed at all"))
        XCTAssertNil(UpdateSignature.designated(inCodesignOutput: ""))
        XCTAssertNil(UpdateSignature.designated(inCodesignOutput: "designated => "))
    }

    func testSelfSignedCopyAcceptsItselfOrDeveloperID() throws {
        let r = try UpdateSignature.requirement(runningCodesignOutput: selfSigned).get()
        XCTAssertEqual(r, #"(identifier "dev.nookdeck.app" and certificate root = H"0b51da47bf63e9b96cc04930c58836bc1ae96525") or ("# + UpdateSignature.developerIDRequirement + ")")
        XCTAssertTrue(compiles(r))
    }

    func testDeveloperIDCopyAcceptsDeveloperIDOnly() throws {
        let r = try UpdateSignature.requirement(runningCodesignOutput: developerID).get()
        XCTAssertTrue(r.hasSuffix("or (" + UpdateSignature.developerIDRequirement + ")"))
        XCTAssertFalse(r.contains("certificate root"), "a Developer ID copy never goes back to the self-signed certificate")
        XCTAssertTrue(compiles(r), "codesign's own output, comments included, must still compile")
    }

    func testAdHocOrUnsignedCopyRefusesEveryUpdate() {
        XCTAssertNil(UpdateSignature.designated(inCodesignOutput: adHoc), "the implicit line is not a designated requirement")
        XCTAssertEqual(UpdateSignature.requirement(runningCodesignOutput: adHoc), .failure(.adHoc))
        XCTAssertEqual(UpdateSignature.requirement(runningCodesignOutput: #"designated => cdhash H"fa5cbf05a40ac75f69aeb6d55b573dd21fd68a75""#), .failure(.adHoc))
        XCTAssertEqual(UpdateSignature.requirement(runningCodesignOutput: "code object is not signed at all"), .failure(.noRequirement))
    }

    func testVerifyKeepsDeepAndStrict() {
        XCTAssertEqual(UpdateSignature.verifyArguments(requirement: "R", app: "/tmp/x/Nookdeck.app"),
                       ["--verify", "--deep", "--strict", "-R", "=R", "/tmp/x/Nookdeck.app"])
    }
}
