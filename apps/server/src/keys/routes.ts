import type { FastifyInstance } from "fastify";
import { KeysUpload, PreKeysUpload, type Bundle } from "@port/shared";
import type { AppDeps } from "../app.ts";
import { HttpError, parse } from "../http.ts";
import { requireAuth } from "../auth/sessions.ts";

export async function keyRoutes(app: FastifyInstance, { db }: AppDeps) {
  const auth = requireAuth(db);

  /** Replaces the caller's identity, signed prekey and all one-time prekeys. */
  app.put("/api/keys", { preHandler: auth }, async (req, reply) => {
    const k = parse(KeysUpload, req.body);
    const userId = req.session!.user.id;
    const data = {
      registrationId: k.registrationId,
      identityKey: k.identityKey,
      signedPreKeyId: k.signedPreKey.keyId,
      signedPreKey: k.signedPreKey.publicKey,
      signedPreKeySig: k.signedPreKey.signature,
    };
    await db.$transaction([
      db.identityKey.upsert({ where: { userId }, update: data, create: { userId, ...data } }),
      db.oneTimePreKey.deleteMany({ where: { userId } }),
      db.oneTimePreKey.createMany({ data: k.preKeys.map((p) => ({ userId, keyId: p.keyId, publicKey: p.publicKey })) }),
    ]);
    return reply.code(204).send();
  });

  app.post("/api/keys/prekeys", { preHandler: auth }, async (req, reply) => {
    const { preKeys } = parse(PreKeysUpload, req.body);
    const userId = req.session!.user.id;
    for (const p of preKeys) {
      await db.oneTimePreKey.upsert({
        where: { userId_keyId: { userId, keyId: p.keyId } },
        update: { publicKey: p.publicKey },
        create: { userId, keyId: p.keyId, publicKey: p.publicKey },
      });
    }
    return reply.code(204).send();
  });

  app.get("/api/keys/count", { preHandler: auth }, async (req) => ({
    count: await db.oneTimePreKey.count({ where: { userId: req.session!.user.id } }),
  }));

  /** Returns the target's public bundle and atomically consumes one one-time prekey. */
  app.get<{ Params: { userId: string } }>("/api/keys/bundle/:userId", { preHandler: auth }, async (req): Promise<Bundle> => {
    const { userId } = req.params;
    const ik = await db.identityKey.findUnique({ where: { userId } });
    if (!ik) throw new HttpError(404, "not_found");

    const preKey = await db.$transaction(async (tx) => {
      const pk = await tx.oneTimePreKey.findFirst({ where: { userId }, orderBy: { keyId: "asc" } });
      if (pk) await tx.oneTimePreKey.delete({ where: { id: pk.id } });
      return pk;
    });
    return {
      registrationId: ik.registrationId,
      identityKey: ik.identityKey,
      signedPreKey: { keyId: ik.signedPreKeyId, publicKey: ik.signedPreKey, signature: ik.signedPreKeySig },
      ...(preKey ? { preKey: { keyId: preKey.keyId, publicKey: preKey.publicKey } } : {}),
    };
  });
}
