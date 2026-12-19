import { createFileRoute } from "@tanstack/react-router";
import { hasSupabaseAdminConfigured, supabaseAdmin } from "@/integrations/supabase/client.server";
import { issueStreamToken } from "@/routes/api/camera/video-feed";

export const Route = createFileRoute("/api/camera/stream-token")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!hasSupabaseAdminConfigured()) {
          return Response.json({ error: "Server authentication not configured" }, { status: 500 });
        }

        const authHeader = request.headers.get("authorization") || "";
        const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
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

        const url = new URL(request.url);
        const cameraId = url.searchParams.get("camera_id") || "ESP32-CAM-01-NORTH";
        const streamToken = issueStreamToken(user.id, cameraId, 300_000);

        return Response.json(
          { token: streamToken, camera_id: cameraId, expires_in: 300 },
          {
            status: 200,
            headers: { "Cache-Control": "no-store, no-cache, must-revalidate" },
          },
        );
      },
    },
  },
});
