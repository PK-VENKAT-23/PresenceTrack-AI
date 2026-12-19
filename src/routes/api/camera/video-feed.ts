import { createFileRoute } from "@tanstack/react-router";
import { hasSupabaseAdminConfigured, supabaseAdmin } from "@/integrations/supabase/client.server";

export const Route = createFileRoute("/api/camera/video-feed")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!hasSupabaseAdminConfigured()) {
          return Response.json({ error: "Server authentication not configured" }, { status: 500 });
        }

        const authHeader = request.headers.get("authorization") || "";
        const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";

        // Also check Supabase auth cookie if present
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

        const { data: authorized, error: roleError } = await supabaseAdmin.rpc("has_any_role", {
          _user_id: user.id,
          _roles: ["security", "super_admin"],
        });

        if (roleError || !authorized) {
          return Response.json(
            { error: "Forbidden: Security or Super Admin role required" },
            { status: 403 },
          );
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
