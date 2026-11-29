import XCTest
@testable import SoupSample

final class BrothTests: XCTestCase {
    func testHueStaysInRange() {
        for i in -3...8 {
            for t in stride(from: -100.0, through: 100.0, by: 7.3) {
                let h = Broth.hue(index: i, at: t)
                XCTAssertGreaterThanOrEqual(h, 0)
                XCTAssertLessThan(h, 1)
            }
        }
    }

    func testOneFullPeriodComesBackToTheStart() {
        let a = Broth.hue(index: 0, at: 5)
        let b = Broth.hue(index: 0, at: 5 + Broth.period)
        XCTAssertEqual(a, b, accuracy: 1e-9)
    }

    func testStartsOnViolet() {
        XCTAssertEqual(Broth.hue(index: 0, at: 0), 257.0 / 360.0, accuracy: 1e-9)
    }
}
