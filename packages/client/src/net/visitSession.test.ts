import type { Room } from "@colyseus/sdk";
import { ClientMessage, ServerMessage } from "@hellovalley/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { apartmentSession } from "./apartmentSession";
import { wantedApartment } from "./apartmentConnection";
import {
  answerVisit,
  apartmentMatches,
  attachVisitMessages,
  chooseHome,
  closeDoorChooser,
  normalizeApartmentCode,
  openDoorChooser,
  openIntercom,
  ringApartment,
  ringByCode,
  takeDoorChoice,
  visitSession,
} from "./visitSession";

/** A stand-in TownRoom: records sends and lets the test deliver server messages. */
function fakeRoom() {
  const handlers = new Map<string, (m: unknown) => void>();
  const sent: [string, unknown][] = [];
  const room = {
    connection: { isOpen: true },
    send: (type: string, payload: unknown) => sent.push([type, payload]),
    onMessage: (type: string, handler: (m: unknown) => void) => {
      handlers.set(type, handler);
      return () => handlers.delete(type);
    },
  };
  return { room: room as unknown as Room, sent, deliver: (type: string, m: unknown) => handlers.get(type)?.(m), handlers };
}

describe("visit session (M17)", () => {
  beforeEach(() => apartmentSession.setState({ visitHost: null }));

  it("asks the intercom who is online and rings an apartment", () => {
    const { room, sent, deliver } = fakeRoom();
    const detach = attachVisitMessages(room);
    openIntercom();
    expect(visitSession.getState()).toMatchObject({ intercomOpen: true, players: null });
    expect(sent).toEqual([[ClientMessage.IntercomList, {}]]);
    deliver(ServerMessage.IntercomList, { players: [{ sessionId: "s1", name: "Alice", apartmentId: "6D", home: true }] });
    expect(visitSession.getState().players).toHaveLength(1);
    ringApartment("s1");
    expect(sent.at(-1)).toEqual([ClientMessage.VisitRequest, { sessionId: "s1" }]);
    deliver(ServerMessage.VisitStatus, { requestId: "r1", state: "pending", ownerName: "Alice", apartmentId: "6D" });
    expect(apartmentSession.getState().visitHost).toBeNull();
    // Accepted: the host's apartment is the next one to join, and the panel closes.
    deliver(ServerMessage.VisitStatus, { requestId: "r1", state: "accepted", ownerName: "Alice", apartmentId: "6D", host: "alice" });
    expect(apartmentSession.getState().visitHost).toBe("alice");
    expect(visitSession.getState().intercomOpen).toBe(false);
    detach();
    expect(visitSession.getState().outgoing).toBeNull();
  });

  it("shows requests ringing at home until answered or closed", () => {
    const { room, sent, deliver, handlers } = fakeRoom();
    const detach = attachVisitMessages(room);
    deliver(ServerMessage.VisitIncoming, { requestId: "a", fromName: "Bob", fromApartment: "2B" });
    deliver(ServerMessage.VisitIncoming, { requestId: "b", fromName: "Carol", fromApartment: "9H" });
    expect(visitSession.getState().incoming.map((r) => r.requestId)).toEqual(["a", "b"]);
    answerVisit("a", true);
    expect(sent.at(-1)).toEqual([ClientMessage.VisitAnswer, { requestId: "a", accept: true }]);
    deliver(ServerMessage.VisitClosed, { requestId: "b" });
    expect(visitSession.getState().incoming).toEqual([]);
    detach();
    expect(handlers.size).toBe(0);
  });

  it("joins the host's apartment during a visit, else your own, only in the apartment", () => {
    expect(wantedApartment("apartment", "me", null, true)).toBe("me");
    expect(wantedApartment("apartment", "me", "alice", true)).toBe("alice");
    expect(wantedApartment("town", "me", "alice", true)).toBeNull();
    expect(wantedApartment("apartment", null, null, true)).toBeNull();
    expect(wantedApartment("apartment", "me", null, false)).toBeNull();
  });

  it("reads typed apartment codes", () => {
    expect(normalizeApartmentCode("6h")).toBe("6H");
    expect(normalizeApartmentCode(" 2b ")).toBe("2B");
    for (const bad of ["", "6", "H6", "0A", "6I", "66H"]) expect(normalizeApartmentCode(bad)).toBeNull();
    const players = [
      { sessionId: "a", name: "Alice", apartmentId: "6H", home: true },
      { sessionId: "b", name: "Bob", apartmentId: "2B", home: false },
    ];
    expect(apartmentMatches(players, "6H").map((p) => p.sessionId)).toEqual(["a"]);
    expect(apartmentMatches(players, "9A")).toEqual([]);
  });

  it("asks at the block door where to go: home, or stay outside", () => {
    const { room } = fakeRoom();
    const detach = attachVisitMessages(room);
    openDoorChooser();
    expect(visitSession.getState().doorOpen).toBe(true);
    chooseHome();
    expect(visitSession.getState().doorOpen).toBe(false);
    expect(takeDoorChoice()).toBe("home");
    // A choice is taken once.
    expect(takeDoorChoice()).toBeNull();
    openDoorChooser();
    closeDoorChooser();
    expect(takeDoorChoice()).toBe("stay");
    detach();
  });

  it("rings an apartment by its code from the block door", () => {
    const { room, sent, deliver } = fakeRoom();
    const detach = attachVisitMessages(room);
    openDoorChooser();
    const alice = { sessionId: "a", name: "Alice", apartmentId: "6H", home: true };
    const bob = { sessionId: "b", name: "Bob", apartmentId: "6H", home: false };
    // Nobody with that code online.
    ringByCode("6H");
    expect(sent.at(-1)).toEqual([ClientMessage.IntercomList, {}]);
    expect(visitSession.getState().doorLookup).toBe("6H");
    deliver(ServerMessage.IntercomList, { players: [] });
    expect(visitSession.getState()).toMatchObject({ doorLookup: null, doorResult: { kind: "none", code: "6H" } });
    // One match rings at once.
    ringByCode("6H");
    deliver(ServerMessage.IntercomList, { players: [alice] });
    expect(sent.at(-1)).toEqual([ClientMessage.VisitRequest, { sessionId: "a" }]);
    expect(visitSession.getState().doorResult).toBeNull();
    // Codes need not be unique: several matches are listed to pick from.
    ringByCode("6H");
    const before = sent.length;
    deliver(ServerMessage.IntercomList, { players: [alice, bob] });
    expect(sent.length).toBe(before);
    expect(visitSession.getState().doorResult).toEqual({ kind: "several", code: "6H", players: [alice, bob] });
    // An intercom list with no lookup waiting rings nobody.
    deliver(ServerMessage.IntercomList, { players: [alice] });
    expect(sent.length).toBe(before);
    // Let in: the chooser closes (the server's teleport walks the visitor inside).
    deliver(ServerMessage.VisitStatus, { requestId: "r1", state: "accepted", ownerName: "Alice", apartmentId: "6H", host: "alice" });
    expect(visitSession.getState().doorOpen).toBe(false);
    detach();
  });
});
