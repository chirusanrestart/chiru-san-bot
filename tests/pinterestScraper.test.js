import test from "node:test";
import assert from "node:assert/strict";
import { searchPinterest } from "../src/services/pinterestScraper.js";

const validPin = {
    id: "123456789",
    url: "https://i.pinimg.com/originals/example.jpg",
    pinUrl: "https://www.pinterest.com/pin/123456789/",
    title: "Example",
    description: "Description",
    animated: false
};

test("runs the Ruby Pinterest provider with bounded arguments and normalizes its JSON", async () => {
    let invocation;
    const pins = await searchPinterest("  anime wallpaper  ", 2, {
        execFileImpl: async (command, args, options) => {
            invocation = { command, args, options };
            return { stdout: JSON.stringify([validPin]) };
        }
    });

    assert.equal(invocation.command, "ruby");
    assert.equal(invocation.args[1], "anime wallpaper");
    assert.equal(invocation.args[2], "2");
    assert.equal(invocation.options.timeout, 45_000);
    assert.deepEqual(pins, [validPin]);
});

test("rejects malformed output from the Ruby Pinterest provider", async () => {
    await assert.rejects(
        searchPinterest("anime", 10, {
            execFileImpl: async () => ({ stdout: "{not-json" })
        }),
        /JSON|Pinterest/i
    );
});

test("discards non-Pinterest image URLs returned by the provider", async () => {
    const pins = await searchPinterest("anime", 10, {
        execFileImpl: async () => ({
            stdout: JSON.stringify([
                validPin,
                { ...validPin, url: "https://example.com/image.jpg" },
                { ...validPin, url: "http://i.pinimg.com/image.jpg" }
            ])
        })
    });

    assert.deepEqual(pins, [validPin]);
});
