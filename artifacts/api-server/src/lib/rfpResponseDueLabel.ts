import { sql } from "drizzle-orm";
import { db } from "../db";

/** DML only: preserve customized labels and ignore similarly named non-RFP fields. */
export async function relabelRfpResponseDue() {
  await db.execute(sql`
    UPDATE ticket_type_fields f SET field_label = 'Response due'
    FROM ticket_types t
    WHERE f.ticket_type_id = t.id AND t.type_key = 'rfp_request'
      AND f.field_key = 'proposal_due_date' AND f.field_label = 'Proposal Due Date'
  `);
}
