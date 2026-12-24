/**
 * Central Zone & Camera-to-Zone Configuration Registry (P6.1).
 *
 * Single source of truth for zone categories, attendance eligibility,
 * and registered ESP32-CAM device assignments.
 *
 * - Pure, read-only configuration (no database or network side effects).
 * - Preserves `WORKSPACE_FLOOR` as the qualifying workspace zone.
 */

export type ZoneCategory =
  | "QUALIFYING_WORKSPACE"
  | "ENTRANCE"
  | "CORRIDOR"
  | "COMMON_AREA";

export type CameraCommissioningStatus = "COMMISSIONED" | "STANDBY" | "UNCOMMISSIONED";

export interface ZoneDefinition {
  id: string;
  label: string;
  category: ZoneCategory;
  qualifiesForAttendance: boolean;
}

export interface CameraZoneAssignment {
  cameraId: string;
  assignedZoneId: string;
  commissioningStatus: CameraCommissioningStatus;
  description: string;
}

export const REGISTERED_ZONES: Record<string, ZoneDefinition> = {
  WORKSPACE_FLOOR: {
    id: "WORKSPACE_FLOOR",
    label: "Workspace Floor",
    category: "QUALIFYING_WORKSPACE",
    qualifiesForAttendance: true,
  },
  CORRIDOR_TRANSIT: {
    id: "CORRIDOR_TRANSIT",
    label: "Corridor",
    category: "CORRIDOR",
    qualifiesForAttendance: false,
  },
  NORTH_ENTRANCE: {
    id: "NORTH_ENTRANCE",
    label: "North Entrance",
    category: "ENTRANCE",
    qualifiesForAttendance: false,
  },
  CAFETERIA_LOUNGE: {
    id: "CAFETERIA_LOUNGE",
    label: "Cafeteria / Lounge",
    category: "COMMON_AREA",
    qualifiesForAttendance: false,
  },
  OUTDOOR_TERRACE: {
    id: "OUTDOOR_TERRACE",
    label: "Outdoor Terrace",
    category: "COMMON_AREA",
    qualifiesForAttendance: false,
  },
};

export const REGISTERED_CAMERAS: Record<string, CameraZoneAssignment> = {
  "ESP32-CAM-01-NORTH": {
    cameraId: "ESP32-CAM-01-NORTH",
    assignedZoneId: "WORKSPACE_FLOOR",
    commissioningStatus: "COMMISSIONED",
    description: "Primary physical ESP32-CAM unit",
  },
  "ESP32-CAM-02-SOUTH": {
    cameraId: "ESP32-CAM-02-SOUTH",
    assignedZoneId: "CORRIDOR_TRANSIT",
    commissioningStatus: "UNCOMMISSIONED",
    description: "Secondary slot (not physically commissioned)",
  },
  "ESP32-CAM-03-EAST": {
    cameraId: "ESP32-CAM-03-EAST",
    assignedZoneId: "NORTH_ENTRANCE",
    commissioningStatus: "UNCOMMISSIONED",
    description: "East/Entrance slot (not physically commissioned)",
  },
  "ESP32-CAM-04-SKY": {
    cameraId: "ESP32-CAM-04-SKY",
    assignedZoneId: "OUTDOOR_TERRACE",
    commissioningStatus: "UNCOMMISSIONED",
    description: "Terrace/Sky slot (not physically commissioned)",
  },
};

export function isValidZoneId(zoneId: string): boolean {
  return Object.prototype.hasOwnProperty.call(REGISTERED_ZONES, zoneId);
}

export function getZoneDefinition(zoneId: string): ZoneDefinition | null {
  return isValidZoneId(zoneId) ? REGISTERED_ZONES[zoneId]! : null;
}

export function isQualifyingWorkspaceZone(zoneId: string): boolean {
  return getZoneDefinition(zoneId)?.qualifiesForAttendance ?? false;
}

export function isValidCameraId(cameraId: string): boolean {
  return Object.prototype.hasOwnProperty.call(REGISTERED_CAMERAS, cameraId);
}

export function getCameraAssignment(cameraId: string): CameraZoneAssignment | null {
  return isValidCameraId(cameraId) ? REGISTERED_CAMERAS[cameraId]! : null;
}

export function listZones(): ZoneDefinition[] {
  return Object.values(REGISTERED_ZONES);
}

export function listCameraAssignments(): CameraZoneAssignment[] {
  return Object.values(REGISTERED_CAMERAS);
}
