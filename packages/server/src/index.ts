import { readConfig } from "./config";
import { createGameServer } from "./server";

const { port, host, firebase } = readConfig();
// No injected stores: createGameServer reads the Firebase config itself and backs every store
// (profiles, layouts, NPCs, inventory, forage, …) with Firestore, enables NPC life and App Check.
// Injecting the verifier and profile store would put it in test mode (in-memory stores for the rest).
const server = createGameServer();
await server.listen(port, host);
console.log(`HelloValley server listening on http://${host}:${port}`);
console.log(
  `Firebase project ${firebase.projectId}` +
    (firebase.authEmulatorHost ? ` (Auth emulator at ${firebase.authEmulatorHost})` : "") +
    (firebase.firestoreEmulatorHost ? ` (Firestore emulator at ${firebase.firestoreEmulatorHost})` : ""),
);
