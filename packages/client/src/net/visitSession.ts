import type { Room } from "@colyseus/sdk";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
// Values from shared that carry no zod (protocol/messages), so the entry chunk stays small.
import {
  ClientMessage,
  type IntercomEntry,
  type IntercomListMessage,
  ServerMessage,
  type VisitAnswerMessage,
  type VisitClosedMessage,
  type VisitIncomingMessage,
  type VisitRequestMessage,
  type VisitStatusMessage,
} from "@hellovalley/shared";
import { apartmentSession } from "./apartmentSession";

/**
 * The lobby intercom and visits (build plan M17, GDD §4.2), over the TownRoom: the intercom
 * panel's list of players online, the visitor's own request and its answer, and the requests
 * ringing at the local player's apartment. An accepted visit names the host whose ApartmentRoom
 * to join next (`apartmentSession.visitHost`); the server walks the visitor in with a teleport.
 *
 * The door chooser: walking into the apartment block's front door (online) stops at the door and
 * asks where to go: home, or a neighbour's apartment by its code (`6H`). A code is looked up in
 * the intercom's list of players online; codes need not be unique, so several matches are listed
 * to pick from. The Player consumes the choice (`takeDoorChoice`) to walk in or step back.
 */

export interface VisitSessionState {
  /** The intercom panel is open. */
  intercomOpen: boolean;
  /** The players the intercom listed, or null while the list is loading. */
  players: readonly IntercomEntry[] | null;
  /** The local player's latest request and where it stands. */
  outgoing: VisitStatusMessage | null;
  /** Requests ringing at the local player's apartment, oldest first. */
  incoming: readonly VisitIncomingMessage[];
  /** The door chooser at the apartment block's front door is open. */
  doorOpen: boolean;
  /** The apartment code being looked up (waiting for the intercom list), or null. */
  doorLookup: string | null;
  /** What the last code lookup found when it did not ring at once. */
  doorResult: DoorLookupResult | null;
}

/** A code lookup that did not ring: nobody with that code is online, or several people share it. */
export type DoorLookupResult = { kind: "none"; code: string } | { kind: "several"; code: string; players: readonly IntercomEntry[] };

const DOOR_CLOSED = { doorOpen: false, doorLookup: null, doorResult: null } as const;

export const visitSession = createStore<VisitSessionState>()(() => ({ intercomOpen: false, players: null, outgoing: null, incoming: [], ...DOOR_CLOSED }));

export function useVisitSession<T>(selector: (state: VisitSessionState) => T): T {
  return useStore(visitSession, selector);
}

let townRoom: Room | null = null;

const send = (type: ClientMessage, payload: unknown) => {
  if (townRoom?.connection.isOpen) townRoom.send(type, payload);
};

/** Opens the intercom panel and asks the room who is online. */
export function openIntercom(): void {
  visitSession.setState({ intercomOpen: true, players: null });
  send(ClientMessage.IntercomList, {});
}

export function closeIntercom(): void {
  visitSession.setState({ intercomOpen: false });
}

/** Rings a player's apartment. */
export function ringApartment(sessionId: string): void {
  const request: VisitRequestMessage = { sessionId };
  send(ClientMessage.VisitRequest, request);
}

/** The owner's answer to a request ringing at their apartment. */
export function answerVisit(requestId: string, accept: boolean): void {
  const answer: VisitAnswerMessage = { requestId, accept };
  send(ClientMessage.VisitAnswer, answer);
  visitSession.setState((s) => ({ incoming: s.incoming.filter((r) => r.requestId !== requestId) }));
}

const APARTMENT_CODE = /^[1-9][A-H]$/;

/** A typed apartment code (`6h`, ` 6H `) as an apartment id (`6H`), or null when it is not one. */
export function normalizeApartmentCode(raw: string): string | null {
  const code = raw.trim().toUpperCase();
  return APARTMENT_CODE.test(code) ? code : null;
}

/** The players online whose apartment has `code`. */
export function apartmentMatches(players: readonly IntercomEntry[], code: string): IntercomEntry[] {
  return players.filter((p) => p.apartmentId === code);
}

/** What the door chooser asked for, waiting for the Player to act on it. */
export type DoorChoice = "home" | "stay";
let doorChoice: DoorChoice | null = null;

/** The walker stopped at the apartment block's front door: ask where to go. */
export function openDoorChooser(): void {
  doorChoice = null;
  visitSession.setState({ ...DOOR_CLOSED, doorOpen: true, intercomOpen: false, outgoing: null });
}

/** Go home through the door. */
export function chooseHome(): void {
  doorChoice = "home";
  visitSession.setState(DOOR_CLOSED);
}

/** Step back from the door and stay in town. */
export function closeDoorChooser(): void {
  doorChoice = "stay";
  visitSession.setState(DOOR_CLOSED);
}

/** The chooser's choice, once (the Player's frame loop calls it). */
export function takeDoorChoice(): DoorChoice | null {
  const choice = doorChoice;
  doorChoice = null;
  return choice;
}

/**
 * Rings the apartment with `code` (already normalized): asks the room who is online and rings
 * the one match when the list arrives (several matches are listed to pick from).
 */
export function ringByCode(code: string): void {
  visitSession.setState({ doorLookup: code, doorResult: null });
  send(ClientMessage.IntercomList, {});
}

/** The intercom list arrived while a code was being looked up. */
function resolveLookup(players: readonly IntercomEntry[]): void {
  const code = visitSession.getState().doorLookup;
  if (!code) return;
  const matches = apartmentMatches(players, code);
  visitSession.setState({ doorLookup: null, doorResult: matches.length === 1 ? null : matches.length === 0 ? { kind: "none", code } : { kind: "several", code, players: matches } });
  if (matches.length === 1) ringApartment(matches[0]!.sessionId);
}

/** Most requests kept on screen at once. */
const MAX_INCOMING = 4;

/** Listens for the intercom and visit messages of a TownRoom until the returned function runs. */
export function attachVisitMessages(room: Room): () => void {
  townRoom = room;
  visitSession.setState({ intercomOpen: false, players: null, outgoing: null, incoming: [], ...DOOR_CLOSED });
  // A fresh town session starts at home: no visit carries over.
  apartmentSession.setState({ visitHost: null });
  const offs = [
    room.onMessage(ServerMessage.IntercomList, ({ players }: IntercomListMessage) => {
      visitSession.setState({ players });
      resolveLookup(players);
    }),
    room.onMessage(ServerMessage.VisitIncoming, (request: VisitIncomingMessage) =>
      visitSession.setState((s) => ({ incoming: [...s.incoming, request].slice(-MAX_INCOMING) })),
    ),
    room.onMessage(ServerMessage.VisitClosed, ({ requestId }: VisitClosedMessage) =>
      visitSession.setState((s) => ({ incoming: s.incoming.filter((r) => r.requestId !== requestId) })),
    ),
    room.onMessage(ServerMessage.VisitStatus, (status: VisitStatusMessage) => {
      // Arrives before the teleport, so the apartment connection joins the host's room.
      if (status.state === "accepted" && status.host) apartmentSession.setState({ visitHost: status.host });
      // The server's teleport puts the visitor inside; the panels close.
      visitSession.setState({ outgoing: status, ...(status.state === "accepted" ? { intercomOpen: false, ...DOOR_CLOSED } : {}) });
    }),
  ];
  return () => {
    for (const off of offs) off();
    if (townRoom === room) {
      townRoom = null;
      visitSession.setState({ intercomOpen: false, players: null, outgoing: null, incoming: [], ...DOOR_CLOSED });
    }
  };
}
