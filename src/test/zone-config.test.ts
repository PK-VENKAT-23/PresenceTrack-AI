import { describe, expect, it } from "vitest";
import {
  getCameraAssignment,
  getZoneDefinition,
  isQualifyingWorkspaceZone,
  isValidCameraId,
  isValidZoneId,
  listCameraAssignments,
  listZones,
} from "@/lib/zone-config";

describe("zone-config (P6.1 & P6.3)", () => {
  it("preserves WORKSPACE_FLOOR as the qualifying workspace zone", () => {
    expect(isValidZoneId("WORKSPACE_FLOOR")).toBe(true);
    expect(isQualifyingWorkspaceZone("WORKSPACE_FLOOR")).toBe(true);
    expect(getZoneDefinition("WORKSPACE_FLOOR")?.category).toBe("QUALIFYING_WORKSPACE");
  });

  it("marks entrance, corridor, and common areas as non-qualifying", () => {
    expect(isQualifyingWorkspaceZone("CORRIDOR_TRANSIT")).toBe(false);
    expect(isQualifyingWorkspaceZone("NORTH_ENTRANCE")).toBe(false);
    expect(isQualifyingWorkspaceZone("CAFETERIA_LOUNGE")).toBe(false);
    expect(isQualifyingWorkspaceZone("OUTDOOR_TERRACE")).toBe(false);
    expect(listZones().length).toBeGreaterThanOrEqual(5);
  });

  it("rejects unknown zone IDs and unknown camera IDs", () => {
    expect(isValidZoneId("UNKNOWN_ZONE")).toBe(false);
    expect(getZoneDefinition("UNKNOWN_ZONE")).toBeNull();
    expect(isQualifyingWorkspaceZone("UNKNOWN_ZONE")).toBe(false);
    expect(isValidCameraId("ESP32-CAM-99-FAKE")).toBe(false);
    expect(getCameraAssignment("ESP32-CAM-99-FAKE")).toBeNull();
  });

  it("registers all four cameras with accurate commissioning status", () => {
    const cameras = listCameraAssignments();
    expect(cameras.map((c) => c.cameraId)).toEqual([
      "ESP32-CAM-01-NORTH",
      "ESP32-CAM-02-SOUTH",
      "ESP32-CAM-03-EAST",
      "ESP32-CAM-04-SKY",
    ]);

    expect(getCameraAssignment("ESP32-CAM-01-NORTH")?.commissioningStatus).toBe("COMMISSIONED");
    expect(getCameraAssignment("ESP32-CAM-02-SOUTH")?.commissioningStatus).toBe("UNCOMMISSIONED");
    expect(getCameraAssignment("ESP32-CAM-03-EAST")?.commissioningStatus).toBe("UNCOMMISSIONED");
    expect(getCameraAssignment("ESP32-CAM-04-SKY")?.commissioningStatus).toBe("UNCOMMISSIONED");
  });
});
