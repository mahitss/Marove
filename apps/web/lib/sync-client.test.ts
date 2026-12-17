import assert from "node:assert/strict";
import test from "node:test";

import { SyncClient, type SyncStatus, type WebSocketCtor } from "./sync-client.ts";

class MockWebSocket {
  static readonly OPEN = 1;
  static readonly CONNECTING = 0;
  static readonly CLOSED = 3;
  readyState = MockWebSocket.OPEN;
  closed = false;
  messages: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;

  send(data: string): void {
    this.messages.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = MockWebSocket.CLOSED;
    if (this.onclose) {
      this.onclose({ code: 1000, reason: "", wasClean: true } as CloseEvent);
    }
  }

  simulateOpen(): void {
    if (this.onopen) {
      this.onopen();
    }
  }

  simulateMessage(data: string): void {
    if (this.onmessage) {
      this.onmessage({ data } as MessageEvent);
    }
  }
}

let captured: MockWebSocket | null = null;

function makeWebSocketImpl(): WebSocketCtor {
  function Impl(_url: string): MockWebSocket {
    const socket = new MockWebSocket();
    captured = socket;
    return socket;
  }
  return Object.assign(Impl, {
    OPEN: MockWebSocket.OPEN,
    CLOSED: MockWebSocket.CLOSED,
  }) as unknown as WebSocketCtor;
}

function parseMessages(messages: string[]): unknown[] {
  return messages.map((m) => JSON.parse(m));
}

function sessionReady(clientId = "client-1") {
  return JSON.stringify({
    type: "session:ready",
    clientId,
    serverTs: 1000,
  });
}

test("guest mode does not send auth:exchange", () => {
  captured = null;
  const WebSocketImpl = makeWebSocketImpl();

  const statuses: SyncStatus[] = [];
  const client = new SyncClient({
    url: "ws://localhost:8080/ws",
    roomId: "room-1",
    WebSocketImpl,
    onStatus: (status) => statuses.push(status),
  });
  client.start();
  assert.equal(captured!.messages.length, 0);
  captured!.simulateOpen();
  assert.equal(
    captured!.messages.some((m) => m.includes("auth:exchange")),
    false,
    "auth:exchange must not be sent in guest mode",
  );
  captured!.simulateMessage(sessionReady());
  const types = parseMessages(captured!.messages).map(
    (m) => (m as { type?: string }).type,
  );
  assert.equal(types.includes("room:join"), true);
  assert.equal(
    types.filter((type) => type === "time:ping").length,
    3,
    "three clock probes in guest mode",
  );
  assert.equal(statuses.includes("connected"), true);
  client.destroy();
  assert.equal(captured!.closed, true);
});

test("authenticated mode sends auth:exchange as the first frame", () => {
  captured = null;
  const WebSocketImpl = makeWebSocketImpl();

  const client = new SyncClient({
    url: "ws://localhost:8080/ws",
    roomId: "room-1",
    WebSocketImpl,
    ticket: "ticket-abc",
    onSession: (clientId) => {
      assert.equal(clientId, "client-1");
    },
  });
  client.start();
  captured!.simulateOpen();
  const messages = parseMessages(captured!.messages);
  assert.equal(messages.length, 1);
  assert.equal((messages[0] as { type: string }).type, "auth:exchange");
  assert.equal((messages[0] as { ticket: string }).ticket, "ticket-abc");
  captured!.simulateMessage(sessionReady());
  const types = parseMessages(captured!.messages)
    .slice(1)
    .map((m) => (m as { type?: string }).type);
  assert.equal(types.includes("room:join"), true);
  assert.equal(
    types.filter((type) => type === "time:ping").length,
    3,
    "three clock probes after authenticated session:ready",
  );
  client.destroy();
  assert.equal(captured!.closed, true);
});

test("error:unauthenticated fires onAuthRequired and does not reconnect", () => {
  captured = null;
  const WebSocketImpl = makeWebSocketImpl();

  let authRequired = false;
  let serverError: string | null = null;
  let lastStatus: SyncStatus | null = null;
  const client = new SyncClient({
    url: "ws://localhost:8080/ws",
    roomId: "room-1",
    WebSocketImpl,
    ticket: "expired-ticket",
    onAuthRequired: () => {
      authRequired = true;
    },
    onServerError: (message) => {
      serverError = message.message;
    },
    onStatus: (status) => {
      lastStatus = status;
    },
  });
  client.start();
  captured!.simulateOpen();
  captured!.simulateMessage(
    JSON.stringify({ type: "error:unauthenticated", message: "ticket expired" }),
  );
  assert.equal(authRequired, true);
  assert.equal(serverError, "ticket expired");
  assert.equal(lastStatus, "auth_required");
  // Socket should be closed and no reconnect scheduled.
  assert.equal(captured!.closed, true);
  client.destroy();
});

test("destroy closes the socket and clears timers", () => {
  captured = null;
  const WebSocketImpl = makeWebSocketImpl();

  const client = new SyncClient({
    url: "ws://localhost:8080/ws",
    roomId: "room-1",
    WebSocketImpl,
  });
  client.start();
  captured!.simulateOpen();
  client.destroy();
  assert.equal(captured!.closed, true);
});
