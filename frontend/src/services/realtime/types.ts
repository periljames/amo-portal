export type RealtimeKind =
  | "chat.message"
  | "chat.message.edited"
  | "chat.message.deleted"
  | "chat.thread.created"
  | "chat.thread.updated"
  | "notification.created"
  | "notification.read"
  | "prompt.authorization"
  | "prompt.task_assigned"
  | "presence.snapshot"
  | "chat.send"
  | "chat.edit"
  | "chat.delete"
  | "ack.delivered"
  | "ack.read"
  | "ack.actioned"
  | "presence.online"
  | "presence.away"
  | "presence.typing";

export type RealtimeEnvelope = {
  v: number;
  id: string;
  ts: number;
  amoId: string;
  userId: string;
  kind: RealtimeKind;
  payload: Record<string, unknown>;
  /** Added only immediately before client-to-gateway publish. Never persisted. */
  authToken?: string;
};

export type BrokerState = "connected" | "reconnecting" | "offline";

export type RealtimeTokenResponse = {
  mqtt_enabled?: boolean;
  token: string;
  broker_ws_url: string;
  client_id: string;
  amo_id: string;
  expires_at: string;
  ttl_seconds: number;
};
