export type OrgType = "Internal" | "Subcontractor" | "Customer";

export interface CrmOrganization {
  id: string;
  name: string;
  type: OrgType;
}

export interface CrmUser {
  id: string;
  name: string;
  email: string;
  roleTitle: string;
  organizationId: string;
  entraId?: string; // Microsoft Entra ID (Active Directory Object ID)
}

export const SEED_ORGANIZATIONS: CrmOrganization[] = [
  { id: "org-aw", name: "Austin Water", type: "Internal" },
  { id: "org-sub1", name: "Apex Leak Detection", type: "Subcontractor" },
  { id: "org-sub2", name: "Texas Utility Services", type: "Subcontractor" },
  { id: "org-c1", name: "Barton Creek Mall", type: "Customer" },
  { id: "org-c2", name: "Domain Northside", type: "Customer" },
];

export const SEED_USERS: CrmUser[] = [
  { id: "u-1", name: "R. Delgado", email: "rdelgado@austinwater.gov", roleTitle: "Field Ops North Lead", organizationId: "org-aw" },
  { id: "u-2", name: "T. Okafor", email: "tokafor@austinwater.gov", roleTitle: "Field Ops Central Lead", organizationId: "org-aw" },
  { id: "u-3", name: "M. S. Reyes", email: "msreyes@austinwater.gov", roleTitle: "Field Ops South Lead", organizationId: "org-aw" },
  { id: "u-4", name: "J. Whitfield", email: "jwhitfield@austinwater.gov", roleTitle: "Collection Systems Lead", organizationId: "org-aw" },
  { id: "u-5", name: "A. Lindqvist", email: "alindqvist@austinwater.gov", roleTitle: "Meter Services Lead", organizationId: "org-aw" },
  { id: "u-6", name: "P. Nakamura", email: "pnakamura@apexleak.com", roleTitle: "Technician", organizationId: "org-sub1" },
  { id: "u-7", name: "D. Villarreal", email: "dvillarreal@txutility.com", roleTitle: "Technician", organizationId: "org-sub2" },
  { id: "u-8", name: "C. Boateng", email: "cboateng@austinwater.gov", roleTitle: "Dispatcher", organizationId: "org-aw" },
  { id: "u-9", name: "Sarah Jenkins", email: "sjenkins@bartoncreek.com", roleTitle: "Facility Manager", organizationId: "org-c1" },
  { id: "u-10", name: "System (SCADA)", email: "system@austinwater.gov", roleTitle: "Automated", organizationId: "org-aw" },
  { id: "u-11", name: "System (Detectors)", email: "system@austinwater.gov", roleTitle: "Automated", organizationId: "org-aw" },
];
