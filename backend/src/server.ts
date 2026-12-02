import app from "./app";
import { env } from "./config/env";
import { assertClientMatchesSchema, prisma } from "./config/prisma";
import { expireUnpaid } from "./lib/confirmOrder";

// Better to refuse to start with one clear line than to start and fail every order.
assertClientMatchesSchema();

const server = app.listen(env.port, () => console.log(`API: http://localhost:${env.port}`));

// Orders left unpaid for a day lapse (lib/confirmOrder): at start, then every half hour.
const lapse = () => { expireUnpaid().catch((e) => console.error("[orders] could not lapse unpaid orders:", e)); };
lapse();
setInterval(lapse, 30 * 60_000).unref();

const shutdown = async () => { server.close(); await prisma.$disconnect(); process.exit(0); };
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
