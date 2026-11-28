import {assert} from "chai";
import {compareVersions, isVersion, updateVerdict} from "../../src/gis/appVersion";

describe("compareVersions", () => {
    it("compares numerically, segment by segment", () => {
        assert.equal(compareVersions("1.10.0", "1.9.0"), 1);
        assert.equal(compareVersions("1.2.1", "1.3.0"), -1);
        assert.equal(compareVersions("1.3", "1.3.0"), 0);
        assert.equal(compareVersions("2", "1.99.99"), 1);
    });
});

describe("isVersion", () => {
    it("accepts dotted numbers only", () => {
        assert.isTrue(isVersion("1.3.0"));
        assert.isTrue(isVersion(" 18.3.0 "));
        assert.isFalse(isVersion("1.3.0-beta"));
        assert.isFalse(isVersion(""));
        assert.isFalse(isVersion(null));
    });
});

describe("updateVerdict", () => {
    const status = {min_version: "1.3.0", latest_version: "1.4.0", message: "Install the APK from the developer"};

    it("blocks a build older than the minimum, with the server's message", () => {
        assert.deepEqual(updateVerdict({installed: "1.2.1", status}),
            {type: "blocked", installed: "1.2.1", required: "1.3.0", message: "Install the APK from the developer"});
    });

    it("only reminds a build between the minimum and the newest", () => {
        assert.deepEqual(updateVerdict({installed: "1.3.0", status}), {type: "reminder", installed: "1.3.0", latest: "1.4.0"});
    });

    it("lets the newest build run", () => {
        assert.equal(updateVerdict({installed: "1.4.0", status}).type, "ok");
        assert.equal(updateVerdict({installed: "1.10.0", status}).type, "ok");
    });

    it("never blocks a debug build", () => {
        assert.equal(updateVerdict({installed: "1", status, isDev: true}).type, "ok");
    });

    it("lets the app run when nothing usable was said", () => {
        assert.equal(updateVerdict({installed: "1.2.0", status: null}).type, "ok");
        assert.equal(updateVerdict({installed: "1.2.0", status: {min_version: null}}).type, "ok");
        assert.equal(updateVerdict({installed: "1.2.0", status: {min_version: "one point three"}}).type, "ok");
        assert.equal(updateVerdict({installed: "unknown", status}).type, "ok");
    });
});
