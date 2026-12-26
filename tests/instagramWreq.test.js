import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { downloadInstagramWithWreq, resolveInstagramMediaWithWreq } from "../src/services/instagramWreq.js";

test("invokes the Rust wreq helper with separate URL and output arguments", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "chiru instagram wreq "));
    const output = path.join(directory, "video output.mp4");
    let call;

    try {
        const result = await downloadInstagramWithWreq(
            "https://www.instagram.com/reel/example/",
            output,
            {
                binaryPath: path.join(directory, "chiru-http-probe"),
                execFileImpl: async (binary, args, options) => {
                    call = { binary, args, options };
                    await writeFile(args[2], Buffer.from("video-data"));
                    return { stdout: "bytes=10", stderr: "" };
                }
            }
        );

        assert.equal(call.args[0], "instagram-download");
        assert.equal(call.args[1], "https://www.instagram.com/reel/example/");
        assert.equal(call.args[2], output);
        assert.equal(call.options.timeout, 210_000);
        assert.equal(result.source, "instagram-wreq");
        assert.equal(result.bytes, 10);
        assert.equal((await readFile(output)).toString(), "video-data");
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

test("returns null when the optional Rust helper is not installed", async () => {
    const error = Object.assign(new Error("missing binary"), { code: "ENOENT" });
    const result = await downloadInstagramWithWreq(
        "https://www.instagram.com/reel/example/",
        path.join(os.tmpdir(), "unused-instagram-video.mp4"),
        {
            binaryPath: "/missing/chiru-http-probe",
            execFileImpl: async () => { throw error; }
        }
    );
    assert.equal(result, null);
});

test("removes partial output when the Rust helper fails", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "chiru instagram wreq "));
    const output = path.join(directory, "partial.mp4");

    try {
        await assert.rejects(
            downloadInstagramWithWreq(
                "https://www.instagram.com/reel/example/",
                output,
                {
                    binaryPath: path.join(directory, "chiru-http-probe"),
                    execFileImpl: async (_binary, _args) => {
                        await writeFile(output, Buffer.from("partial"));
                        throw new Error("HTTP 403");
                    }
                }
            ),
            /HTTP 403/
        );
        await assert.rejects(stat(output), { code: "ENOENT" });
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});


test("fails when the helper exits successfully without producing an output file", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "chiru instagram wreq "));
    const output = path.join(directory, "missing-output.mp4");

    try {
        await assert.rejects(
            downloadInstagramWithWreq(
                "https://www.instagram.com/reel/example/",
                output,
                {
                    binaryPath: path.join(directory, "chiru-http-probe"),
                    execFileImpl: async () => ({ stdout: "bytes=0", stderr: "" })
                }
            ),
            { code: "ENOENT" }
        );
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});


test("resolves a public Instagram CDN URL using the Rust helper", async () => {
    let call;
    const mediaUrl = "https://scontent.cdninstagram.com/video.mp4?token=a&quality=high";
    const result = await resolveInstagramMediaWithWreq(
        "https://www.instagram.com/reel/example/",
        {
            binaryPath: "/test/chiru-http-probe",
            execFileImpl: async (binary, args, options) => {
                call = { binary, args, options };
                return { stdout: `media_url=${mediaUrl}\n`, stderr: "" };
            }
        }
    );

    assert.equal(call.binary, "/test/chiru-http-probe");
    assert.deepEqual(call.args, ["instagram-resolve", "https://www.instagram.com/reel/example/"]);
    assert.equal(call.options.timeout, 45_000);
    assert.equal(result, mediaUrl);
});

test("rejects a resolver URL outside the Instagram CDN allowlist", async () => {
    await assert.rejects(
        resolveInstagramMediaWithWreq("https://www.instagram.com/reel/example/", {
            execFileImpl: async () => ({
                stdout: "media_url=https://example.org/video.mp4\n",
                stderr: ""
            })
        }),
        /invalid or unsupported Instagram media URL/
    );
});

test("returns null when the optional resolver binary is missing", async () => {
    const error = Object.assign(new Error("missing binary"), { code: "ENOENT" });
    const result = await resolveInstagramMediaWithWreq(
        "https://www.instagram.com/reel/example/",
        { execFileImpl: async () => { throw error; } }
    );
    assert.equal(result, null);
});

test("propagates resolver failures so the downloader can use its normal fallback", async () => {
    await assert.rejects(
        resolveInstagramMediaWithWreq("https://www.instagram.com/reel/example/", {
            execFileImpl: async () => { throw new Error("HTTP 403"); }
        }),
        /HTTP 403/
    );
});
