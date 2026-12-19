import { describe, expect, it } from "vitest";
import { issueStreamToken } from "@/routes/api/camera/video-feed";

describe("Camera signed stream tokens", () => {
  it("issues a two-part base64url signed token bound to user and camera", () => {
    const token = issueStreamToken("user-123", "ESP32-CAM-01-NORTH", 300_000);
    const parts = token.split(".");
    expect(parts.length).toBe(2);
    const payload = JSON.parse(Buffer.from(parts[0]!, "base64url").toString("utf8")) as {
      sub: string;
      cam: string;
      exp: number;
    };
    expect(payload.sub).toBe("user-123");
    expect(payload.cam).toBe("ESP32-CAM-01-NORTH");
    expect(payload.exp).toBeGreaterThan(Date.now());
  });

  it("embeds an expired timestamp when ttl is negative", () => {
    const token = issueStreamToken("user-123", "ESP32-CAM-01-NORTH", -1000);
    const payload = JSON.parse(
      Buffer.from(token.split(".")[0]!, "base64url").toString("utf8"),
    ) as { exp: number };
    expect(payload.exp).toBeLessThan(Date.now());
  });

  it("produces different signatures for different cameras", () => {
    const t1 = issueStreamToken("user-123", "ESP32-CAM-01-NORTH", 300_000);
    const t2 = issueStreamToken("user-123", "ESP32-CAM-02-SOUTH", 300_000);
    expect(t1.split(".")[1]).not.toBe(t2.split(".")[1]);
  });
});
