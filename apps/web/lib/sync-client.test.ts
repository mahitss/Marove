import assert from "node:assert/strict";
import test from "node:test";

import { SyncClient, type SyncStatus, type WebSocketCtor } from "./sync-client.ts";
import type {
  ErrorMessage,
  QueueStateMessage,
  SessionReadyMessage,
} from "./sync-protocol.ts";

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

test("error:unauthorized fires onAuthRequired and does not reconnect", () => {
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
    JSON.stringify({ type: "error:unauthorized", message: "ticket expired" }),
  );
  assert.equal(authRequired, true);
  assert.equal(serverError, "ticket expired");
  assert.equal(lastStatus, "auth_required");
  // Socket should be closed and no reconnect scheduled.
  assert.equal(captured!.closed, true);
  client.destroy();
});

test("sends typed queue commands and validates YouTube IDs", () => {
  captured = null;
  const WebSocketImpl = makeWebSocketImpl();
  const client = new SyncClient({
    url: "ws://localhost:8080/ws",
    roomId: "room-1",
    WebSocketImpl,
  });
  client.start();
  captured!.simulateOpen();
  // Commands before session:ready are rejected.
  assert.equal(client.sendQueueAdd("dQw4w9WgXcQ"), false);
  captured!.simulateMessage(sessionReady());
  captured!.messages.length = 0;

  assert.equal(client.sendQueueAdd("dQw4w9WgXcQ"), true);
  assert.equal(client.sendQueueAdd("https://youtu.be/dQw4w9WgXcQ"), false);
  assert.equal(client.sendQueueAdd("dQw4w9WgXcQ!"), false);
  assert.equal(client.sendQueueAdd("short"), false);
  assert.equal(client.sendQueueAdd(""), false);
  assert.equal(client.sendQueueVote("item-1", "up"), true);
  assert.equal(client.sendQueueVote("item-1", "down"), true);
  assert.equal(
    client.sendQueueVote("item-1", "sideways" as unknown as "up"),
    false,
  );
  assert.equal(client.sendQueueVote(" ", "up"), false);
  assert.equal(client.sendQueueRemove("item-1"), true);
  assert.equal(client.sendQueueRemove(""), false);
  assert.equal(client.sendQueueSkip(), true);

  assert.deepEqual(parseMessages(captured!.messages), [
    { type: "queue:add", videoId: "dQw4w9WgXcQ" },
    { type: "queue:vote", itemId: "item-1", direction: "up" },
    { type: "queue:vote", itemId: "item-1", direction: "down" },
    { type: "queue:remove", itemId: "item-1" },
    { type: "queue:skip" },
  ]);
  client.destroy();
});

test("emits queue:state and error:rate_limited to callbacks", () => {
  captured = null;
  const WebSocketImpl = makeWebSocketImpl();
  const queueStates: QueueStateMessage[] = [];
  const serverErrors: ErrorMessage[] = [];
  const client = new SyncClient({
    url: "ws://localhost:8080/ws",
    roomId: "room-1",
    WebSocketImpl,
    onQueueState: (message) => queueStates.push(message),
    onServerError: (message) => serverErrors.push(message),
  });
  client.start();
  captured!.simulateOpen();
  captured!.simulateMessage(sessionReady());
  captured!.simulateMessage(
    JSON.stringify({
      type: "queue:state",
      roomId: "room-1",
      revision: 2,
      items: [
        {
          id: "item-1",
          videoId: "dQw4w9WgXcQ",
          addedBy: "user-1",
          position: 0,
          voteCount: 1,
          status: "queued",
        },
      ],
      serverTs: 1000,
    }),
  );
  captured!.simulateMessage(
    JSON.stringify({
      type: "error:rate_limited",
      code: "rate_limited",
      message: "too many requests; slow down",
    }),
  );
  captured!.simulateMessage(
    JSON.stringify({
      type: "error:forbidden",
      code: "forbidden",
      message: "only the room host may remove queue items",
    }),
  );
  assert.equal(queueStates.length, 1);
  assert.equal(queueStates[0].items[0].videoId, "dQw4w9WgXcQ");
  assert.equal(serverErrors.length, 2);
  assert.equal(serverErrors[0].type, "error:rate_limited");
  assert.equal(serverErrors[1].type, "error:forbidden");
  client.destroy();
});

test("authenticated session:ready refreshes identity without duplicate join or probes", () => {
  captured = null;
  const WebSocketImpl = makeWebSocketImpl();
  const readyMessages: SessionReadyMessage[] = [];
  const client = new SyncClient({
    url: "ws://localhost:8080/ws",
    roomId: "room-1",
    WebSocketImpl,
    ticket: "ticket-abc",
    onReady: (message) => readyMessages.push(message),
  });
  client.start();
  captured!.simulateOpen();
  captured!.simulateMessage(sessionReady());
  assert.equal(
    parseMessages(captured!.messages).filter(
      (m) => (m as { type?: string }).type === "room:join",
    ).length,
    1,
  );
  assert.equal(
    parseMessages(captured!.messages).filter(
      (m) => (m as { type?: string }).type === "time:ping",
    ).length,
    3,
  );
  captured!.messages.length = 0;
  captured!.simulateMessage(
    JSON.stringify({
      type: "session:ready",
      clientId: "client-1",
      serverTs: 1001,
      authenticated: true,
      userId: "user-1",
      displayName: "Host",
      platformRole: "user",
    }),
  );
  assert.equal(
    captured!.messages.length,
    0,
    "auth identity update must not resend room:join or clock probes",
  );
  assert.equal(readyMessages.length, 2);
  assert.equal(readyMessages[1].authenticated, true);
  assert.equal(readyMessages[1].userId, "user-1");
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
  assert.equal(client.isOpen(), false);
  assert.equal(client.resume(), "noop");
});

test("resume refreshes room state and clock probes when open, reconnects when dropped", () => {
  captured = null;
  const WebSocketImpl = makeWebSocketImpl();

  const client = new SyncClient({
    url: "ws://localhost:8080/ws",
    roomId: "ROOM-1",
    WebSocketImpl,
  });
  client.start();
  captured!.simulateOpen();
  captured!.simulateMessage(sessionReady("client-1"));

  assert.equal(client.isOpen(), true);
  const firstSocket = captured!;
  firstSocket.messages = [];

  assert.equal(client.resume(), "refreshed");
  const types = parseMessages(firstSocket.messages).map(
    (m) => (m as { type?: string }).type,
  );
  assert.equal(types[0], "room:join");
  assert.equal(types.filter((t) => t === "time:ping").length, 3);

  // Drop the socket and verify resume reconnects immediately.
  firstSocket.close();
  assert.equal(client.isOpen(), false);
  assert.equal(client.resume(), "reconnecting");
  assert.notEqual(captured, firstSocket);

  client.destroy();
});
