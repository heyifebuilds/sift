// Built-in destination templates (headers only, no data) for the CRMs people
// most often import into. Having these in the app means Match & check works
// without the user hunting down their CRM's sample import file: pick the
// destination, map, run the readiness check.
//
// Column names are VERIFIED against vendor documentation (July 2026); each
// preset cites its source. If a vendor renames fields, update from the same
// source, never from memory.

export type CrmPreset = {
  id: string;
  label: string;
  columns: string[];
  /** Columns every row must fill, from the same vendor source as the columns. */
  required: string[];
  /** At least one of these must be filled on every row (HubSpot contacts). */
  oneOf?: string[];
};

export const CRM_PRESETS: CrmPreset[] = [
  {
    // Source: knowledge.hubspot.com "HubSpot's default contact properties" +
    // "Set up your import file". HubSpot labels are SENTENCE case ("First
    // name", not "First Name"); the importer auto-matches headers to
    // properties, with Email as the dedupe key. A contact needs at least one
    // of First name / Last name / Email.
    id: "hubspot-contacts",
    label: "HubSpot · Contacts",
    required: [],
    oneOf: ["First name", "Last name", "Email"],
    columns: [
      "First name",
      "Last name",
      "Email",
      "Phone number",
      "Company name",
      "Job title",
      "Lifecycle stage",
      "Lead status",
      "City",
      "State/Region",
      "Postal code",
      "Country/Region",
      "Website URL",
    ],
  },
  {
    // Source: Salesforce Field Reference Guide + Object Reference (Summer '26,
    // developer.salesforce.com): the contact phone label is "Business Phone"
    // and the description label is "Contact Description". Last Name is
    // required. "Account Name" is the page-layout/mapping label for the
    // account lookup.
    id: "salesforce-contacts",
    label: "Salesforce · Contacts",
    required: ["Last Name"],
    columns: [
      "First Name",
      "Last Name",
      "Email",
      "Business Phone",
      "Title",
      "Account Name",
      "Mailing Street",
      "Mailing City",
      "Mailing State/Province",
      "Mailing Zip/Postal Code",
      "Mailing Country",
      "Lead Source",
      "Contact Description",
    ],
  },
  {
    // Source: Salesforce Field Reference Guide, Lead (Summer '26). Last Name
    // and Company are required; the status field's documented label is
    // "Status"; address parts are "State/Province" and "Zip/Postal Code".
    id: "salesforce-leads",
    label: "Salesforce · Leads",
    required: ["Last Name", "Company"],
    columns: [
      "First Name",
      "Last Name",
      "Email",
      "Phone",
      "Company",
      "Title",
      "Lead Source",
      "Status",
      "Street",
      "City",
      "State/Province",
      "Zip/Postal Code",
      "Country",
      "Industry",
      "Rating",
    ],
  },
  {
    // Source: Pipedrive's own sample import spreadsheet and default-fields doc
    // (support.pipedrive.com "Importing data into Pipedrive with spreadsheets"
    // + "Sample import spreadsheets"). Headers use Pipedrive's Entity - Field
    // convention so its importer auto-maps them. Job title and postal address
    // are NOT default Person fields, so they are deliberately absent.
    id: "pipedrive-people",
    label: "Pipedrive · People",
    // A person needs a name (support.pipedrive.com "Importing: mandatory fields").
    required: ["Person - Name"],
    columns: [
      "Person - Name",
      "Person - Email (Work)",
      "Person - Phone",
      "Person - Label",
      "Person - Owner",
      "Organization - Name",
    ],
  },
  {
    // Source: Dataverse contact table reference (learn.microsoft.com,
    // entities/contact) + the Import from Excel/CSV flow (dynamics365/sales/
    // import-data). Last Name is the only required field; Company Name is a
    // lookup that resolves against existing accounts.
    id: "dynamics-contacts",
    label: "Dynamics 365 · Contacts",
    required: ["Last Name"],
    columns: [
      "First Name",
      "Last Name",
      "Email",
      "Business Phone",
      "Mobile Phone",
      "Job Title",
      "Company Name",
      "Address 1: Street 1",
      "Address 1: City",
      "Address 1: State/Province",
      "Address 1: ZIP/Postal Code",
      "Address 1: Country/Region",
    ],
  },
  {
    // Source: mailchimp.com/help/import-contacts-mailchimp + format-guidelines.
    // Email Address is the only required column; First/Last Name, Phone and
    // Address are default audience fields; a Tags column is applied as tags
    // during import.
    id: "mailchimp-audience",
    label: "Mailchimp · Audience",
    required: ["Email Address"],
    columns: ["Email Address", "First Name", "Last Name", "Phone Number", "Address", "Tags"],
  },
];

/** The built-in preset these exact columns came from, if any. Matched on the
 * column list, so a recipe that restores a preset's columns keeps its rules. */
export function presetFor(columns: string[]): CrmPreset | null {
  return CRM_PRESETS.find((p) => p.columns.length === columns.length && p.columns.every((c, i) => c === columns[i])) ?? null;
}
