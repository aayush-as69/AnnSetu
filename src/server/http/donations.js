// Donation form defaults and the donor's donation lifecycle.
import { z } from "zod";
import { db } from "@/db";
import { forbidden } from "../errors";
import { rateLimit } from "../ratelimit";
import { getPolicy } from "../core";
import { resolvePickup } from "../extensions";
import * as rescue from "../rescue";
import * as q from "../queries";
import { ownedUpload, markAttached } from "../evidence";
import { DonationFields, ok } from "./shared";

const CreateDonation = z.object({ ...DonationFields, submit: z.boolean().optional() });

const DONATION_ACTIONS = z.discriminatedUnion("action", [
  z.object({ action: z.literal("submit") }),
  z.object({ action: z.literal("cancel"), reason: z.string().max(200).optional() }),
  z.object({ action: z.literal("rematch") }),
  z.object({ action: z.literal("update"), patch: z.object(DonationFields).partial() }),
  z.object({ action: z.literal("raise_safety"), note: z.string().min(5).max(400) }),
]);

export const donationRoutes = [
  // ---- policy defaults used to pre-fill the donation form (no admin-only detail)
  {
    m: "GET",
    p: "/policy/defaults",
    roles: ["donor", "admin"],
    h: async ({ session }) => {
      const p = await getPolicy(session.mode);
      return ok({ maxHoursSincePrep: p.maxHoursSincePrep, minHandoverBufferMinutes: p.minHandoverBufferMinutes });
    },
  },
  // ---- donations
  {
    m: "GET",
    p: "/donations",
    roles: ["donor", "admin"],
    h: async ({ session, query }) => ok({ donations: await q.listDonations(session, { scope: query.scope || "all" }) }),
  },
  {
    m: "POST",
    p: "/donations",
    roles: ["donor"],
    idem: true,
    h: async ({ body, ctx, session }) => {
      await rateLimit(`don:${ctx.actor.id}`, 30, 600000);
      const b = CreateDonation.parse(body);
      const { submit, ...input } = b;
      Object.assign(
        input,
        await resolvePickup(ctx, { ...input, branchId: body.branchId ? z.string().uuid().parse(body.branchId) : null }),
      );
      if (input.photoKey) await ownedUpload(session, input.photoKey, "donation_photo"); // someone else's upload is never attachable
      const d = await rescue.createDonation(ctx, input);
      if (input.photoKey) await markAttached(db, input.photoKey);
      if (submit) return ok({ donation: d, ...(await rescue.submitDonation(ctx, d.id)) }, 201);
      return ok({ donation: d }, 201);
    },
  },
  {
    m: "GET",
    p: "/donations/:id",
    roles: ["donor", "ngo", "volunteer", "admin"],
    h: async ({ session, params }) => ok(await q.donationDetail(session, params.id)),
  },
  {
    m: "GET",
    p: "/donations/:id/preview",
    roles: ["donor", "admin"],
    h: async ({ session, ctx, params }) => {
      await q.donationDetail(session, params.id);
      return ok(await rescue.previewMatching(ctx, params.id));
    },
  },
  {
    m: "POST",
    p: "/donations/:id/actions",
    roles: ["donor", "ngo", "volunteer", "admin"],
    idem: true,
    h: async ({ body, ctx, params, session }) => {
      const b = DONATION_ACTIONS.parse(body);
      if (b.action === "raise_safety") return ok(await rescue.raiseSafetyException(ctx, params.id, b.note));
      if (!["donor", "admin"].includes(session.role)) throw forbidden();
      if (session.role === "donor") await q.donationDetail(session, params.id);
      if (b.action === "submit") return ok(await rescue.submitDonation(ctx, params.id));
      if (b.action === "cancel") return ok(await rescue.cancelDonation(ctx, params.id, b.reason));
      if (b.action === "rematch") return ok(await rescue.runMatching(ctx, params.id, {}));
      // Same rule as creating a donation: only the caller's own photo upload can be attached.
      if (b.patch?.photoKey) await ownedUpload(session, b.patch.photoKey, "donation_photo");
      const donation = await rescue.updateDonationInfo(ctx, params.id, b.patch);
      if (b.patch?.photoKey) await markAttached(db, b.patch.photoKey);
      return ok({ donation });
    },
  },
];
