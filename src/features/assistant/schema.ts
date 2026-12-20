// What the assistant endpoints accept. Pure rules, no server code.
import { z } from "zod";

/** POST /api/outbox/:id/approve (an edited text is optional) */
export const ApproveBody = z.object({ text: z.string().optional() });

/** POST /api/accounts/:id/fans/:id/reply */
export const ReplyBody = z.object({
  text: z.string().default(""),
  media: z.array(z.string().regex(/^\d{1,20}$/)).max(20).default([]), // vault media ids
  price: z.number().min(0).max(500).default(0),
});


