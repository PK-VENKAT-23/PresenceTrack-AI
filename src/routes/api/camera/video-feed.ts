import crypto from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import { hasSupabaseAdminConfigured, supabaseAdmin } from "@/integrations/supabase/client.server";

function getStreamSigningSecret(): string {
  const secret = process.env["GATEWAY_PROXY_SECRET"] || process.env["ESP32_DEVICE_KEY"] || "";
  if (!secret && process.env["NODE_ENV"] === "production") {
    throw new Error("Stream signing secret is not configured in production");
  }
  return secret || "dev-stream-signing-key";
}

function verifyStreamToken(token: string, expectedCameraId: string): boolean {
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return false;

  const secret = getStreamSigningSecret();
  const expectedSig = crypto.createHmac("sha256", secret).update(payloadB64).digest("base64url");
  const sigBuf = Buffer.from(sigB64);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return false;

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as {
      sub?: string;
      cam?: string;
      exp?: number;
    };
    if (!payload.sub || !payload.exp || Date.now() > payload.exp) return false;
    if (payload.cam && payload.cam !== expectedCameraId) return false;
    return true;
  } catch {
    return false;
  }
}

export function issueStreamToken(userId: string, cameraId = "ESP32-CAM-01-NORTH", ttlMs = 300_000): string {
  const payloadB64 = Buffer.from(
    JSON.stringify({ sub: userId, cam: cameraId, exp: Date.now() + ttlMs }),
  ).toString("base64url");
  const sig = crypto.createHmac("sha256", getStreamSigningSecret()).update(payloadB64).digest("base64url");
  return `${payloadB64}.${sig}`;
}

export const Route = createFileRoute("/api/camera/video-feed")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const streamToken = url.searchParams.get("token");
        const cameraId = url.searchParams.get("camera_id") || "ESP32-CAM-01-NORTH";

        let authorized = false;
        if (streamToken) {
          try {
            authorized = verifyStreamToken(streamToken, cameraId);
          } catch {
            return Response.json({ error: "Server signing secret not configured" }, { status: 500 });
          }
          if (!authorized) {
            return Response.json({ error: "Invalid or expired stream token" }, { status: 401 });
          }
        } else {
          if (!hasSupabaseAdminConfigured()) {
            return Response.json({ error: "Server authentication not configured" }, { status: 500 });
          }

          const authHeader = request.headers.get("authorization") || "";
          const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";

          let cookieToken = "";
          const cookieHeader = request.headers.get("cookie") || "";
          const match = cookieHeader.match(/sb-[^=]+-auth-token=([^;]+)/);
          if (match?.[1]) {
            try {
              const parsed = JSON.parse(decodeURIComponent(match[1]));
              cookieToken = parsed?.access_token || (Array.isArray(parsed) ? parsed[0] : "") || "";
            } catch {
              cookieToken = "";
            }
          }

          const token = bearerToken || cookieToken;
          if (!token) {
            return Response.json({ error: "Authentication required" }, { status: 401 });
          }

          const {
            data: { user },
            error: authError,
          } = await supabaseAdmin.auth.getUser(token);

          if (authError || !user) {
            return Response.json({ error: "Authentication required" }, { status: 401 });
          }

          const { data: hasRole, error: roleError } = await supabaseAdmin.rpc("has_any_role", {
            _user_id: user.id,
            _roles: ["security", "super_admin"],
          });

          if (roleError || !hasRole) {
            return Response.json(
              { error: "Forbidden: Security or Super Admin role required" },
              { status: 403 },
            );
          }
          authorized = true;
        }

        if (!authorized) {
          return Response.json({ error: "Unauthorized" }, { status: 401 });
        }

        const gatewayUrl = (
          process.env["VISION_GATEWAY_URL"] || "http://localhost:8001"
        ).replace(/\/+$/, "");

        const headers: Record<string, string> = {};
        const gwSecret = process.env["GATEWAY_PROXY_SECRET"];
        if (gwSecret) {
          headers["x-gateway-secret"] = gwSecret;
        } else if (process.env["NODE_ENV"] === "production") {
          return Response.json(
            { error: "Server gateway secret is not configured" },
            { status: 500 },
          );
        }
        const cfId = process.env["CF_ACCESS_CLIENT_ID"];
        const cfSecret = process.env["CF_ACCESS_CLIENT_SECRET"];
        if (cfId && cfSecret) {
          headers["CF-Access-Client-Id"] = cfId;
          headers["CF-Access-Client-Secret"] = cfSecret;
        }

        try {
          const upstream = await fetch(`${gatewayUrl}/video_feed`, {
            headers,
            signal: request.signal,
          });

          if (!upstream.ok || !upstream.body) {
            return Response.json(
              { error: "Camera stream unavailable" },
              { status: upstream.status || 502 },
            );
          }

          return new Response(upstream.body, {
            status: 200,
            headers: {
              "Content-Type":
                upstream.headers.get("content-type") ||
                "multipart/x-mixed-replace; boundary=frame",
              "Cache-Control": "no-store, no-cache, must-revalidate",
            },
          });
        } catch {
          return Response.json({ error: "Vision Gateway unreachable" }, { status: 502 });
        }
      },
    },
  },
});
