import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import { getApiBaseUrl } from "../../services/config";
import { clearApiResponseCache } from "../../services/apiClient";
import { queryMatchesRealtimeMarkers, realtimeQueryMarkers } from "../../services/portalRealtimeInvalidation";
import { getCachedUser, getContext, getToken, onSessionEvent } from "../../services/auth";
import { playNotificationChirp, pushDesktopNotification } from "../../services/notificationPreferences";
import { fetchHealthz, fetchServerTime, RealtimeHttpError } from "../../services/realtime/api";
import { RealtimeMqttClient } from "../../services/realtime/mqtt";
import type { BrokerState } from "../../services/realtime/types";
import { publishQmsRealtimeEvent, publishQmsRealtimeState } from "../../services/qmsAuditRealtime";
import { RealtimeContext } from "./realtimeContext";
import { isRealtimeEnabled } from "../../utils/featureFlags";
import {
  getPortalConnectivity,
  isPortalReady,
  onPortalConnectivityChange,
} from "../../services/portalConnectivity";

export type RealtimeStatus = "live" | "syncing" | "offline";
export type BackendHealth = "ok" | "degraded";

export type ActivityEvent = {
  id: string;
  type: string;
  entityType: string;
  entityId: string;
  action: string;
  timestamp: string;
  actor?: { userId?: string; name?: string; department?: string } | null;
  metadata?: Record<string, unknown>;
};


const eventSchema = z.object({
  id: z.string(),
  type: z.string(),
  entityType: z.string(),
  entityId: z.string(),
  action: z.string(),
  timestamp: z.string(),
  actor: z.object({ userId: z.string().optional(), name: z.string().optional(), department: z.string().optional() }).nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const MAX_ACTIVITY = 1500;
const PRESENCE_CLIENT_KEY = "amo_presence_client_instance_v1";

function presenceClientInstanceId(): string {
  const existing = sessionStorage.getItem(PRESENCE_CLIENT_KEY);
  if (existing) return existing;
  const value = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  sessionStorage.setItem(PRESENCE_CLIENT_KEY, value);
  return value;
}

function isLoginSurface(): boolean {
  if (typeof window === "undefined") return false;
  return /\/login\/?$/.test(window.location.pathname);
}

type ParsedSseEvent = { event: string; data: string; id?: string };
function parseSseBlock(block: string): ParsedSseEvent | null {
  const lines = block.split(/\r?\n/);
  let event = "message";
  let id: string | undefined;
  const dataLines: string[] = [];
  for (const line of lines) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("event:")) event = line.slice(6).trim() || "message";
    else if (line.startsWith("id:")) id = line.slice(3).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
  }
  if (!dataLines.length) return null;
  return { event, data: dataLines.join("\n"), id };
}

export const RealtimeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<RealtimeStatus>("syncing");
  const [brokerState, setBrokerState] = useState<BrokerState>("offline");
  const [backendHealth, setBackendHealth] = useState<BackendHealth>("ok");
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [currentTime, setCurrentTime] = useState<Date>(new Date());
  const [lastGoodServerTime, setLastGoodServerTime] = useState<Date | null>(null);
  const [lastClockSyncAt, setLastClockSyncAt] = useState<Date | null>(null);
  const [activity, setActivity] = useState<ActivityEvent[]>([]);
  const controllerRef = useRef<AbortController | null>(null);
  const reconnectTimer = useRef<number | null>(null);
  const connectRef = useRef<() => void>(() => undefined);
  const retryCount = useRef(0);
  const staleIntervalRef = useRef<number | null>(null);
  const [staleSeconds, setStaleSeconds] = useState(0);
  const [isOnline, setIsOnline] = useState<boolean>(() => getPortalConnectivity().state === "ONLINE");
  const [clockSource, setClockSource] = useState<"server" | "local">("local");
  const clockOffsetMsRef = useRef(0);
  const frozenClockRef = useRef<number | null>(null);
  const mqttRef = useRef<RealtimeMqttClient | null>(null);
  const ctx = getContext();
  const cachedUser = getCachedUser();
  const isPlatformUser = Boolean(cachedUser?.is_superuser && !cachedUser?.amo_id);
  const lastEventKey = `amo:last-event-id:${cachedUser?.id || "anonymous"}:${ctx.amoCode || "unknown"}`;
  const lastPortalActivityRef = useRef(Date.now());
  const presenceStateRef = useRef<"online" | "away">("online");
  const presenceAuthRejectedRef = useRef(false);
  const qmsInvalidateTimerRef = useRef<number | null>(null);
  const pendingInvalidationMarkers = useRef(new Set<string>());
  const deliveredEventIds = useRef(new Set<string>());
  useEffect(() => {
    deliveredEventIds.current.clear();
    pendingInvalidationMarkers.current.clear();
    setActivity([]);
  }, [lastEventKey]);

  const isStale = !isOnline || (status === "offline" && !lastGoodServerTime);

  const schedulePortalInvalidate = useCallback((markers: string[]) => {
    markers.forEach((marker) => pendingInvalidationMarkers.current.add(marker));
    if (qmsInvalidateTimerRef.current != null) return;
    qmsInvalidateTimerRef.current = window.setTimeout(() => {
      qmsInvalidateTimerRef.current = null;
      const changed = [...pendingInvalidationMarkers.current];
      pendingInvalidationMarkers.current.clear();
      clearApiResponseCache();
      void queryClient.invalidateQueries({
        predicate: (query) => {
          return queryMatchesRealtimeMarkers(query.queryKey, changed);
        },
        refetchType: "active",
      });
    }, 250);
  }, [queryClient]);

  const serverNow = useCallback(() => {
    if (frozenClockRef.current !== null) return new Date(frozenClockRef.current);
    return new Date(Date.now() + clockOffsetMsRef.current);
  }, []);

  const syncServerTime = useCallback(async () => {
    try {
      const data = await fetchServerTime();
      clockOffsetMsRef.current = data.epoch_ms - Date.now();
      frozenClockRef.current = null;
      setClockSource("server");
      const syncedTime = new Date(data.epoch_ms);
      setLastGoodServerTime(syncedTime);
      setLastClockSyncAt(new Date());
      setCurrentTime(syncedTime);
      setStatus((prev) => (prev === "offline" ? "live" : prev));
    } catch {
      if (frozenClockRef.current === null) frozenClockRef.current = Date.now() + clockOffsetMsRef.current;
    }
  }, []);


  const sendPresenceHeartbeat = useCallback(async (state: "online" | "away" = "online", reason = "heartbeat", keepalive = false) => {
    if (isPlatformUser || isLoginSurface() || presenceAuthRejectedRef.current) return;
    const token = getToken();
    if (!token || !isRealtimeEnabled() || !isPortalReady()) return;
    presenceStateRef.current = state;
    try {
      const response = await fetch(`${getApiBaseUrl()}/api/realtime/presence`, {
        method: "POST",
        credentials: "include",
        keepalive,
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          state,
          reason,
          client_instance_id: presenceClientInstanceId(),
        }),
      });
      if (response.status === 401 || response.status === 403) {
        // A stale bearer token must not create a 30-second stream of failed
        // presence calls. Session authentication is authoritative; the next
        // authenticated session event re-enables best-effort presence.
        presenceAuthRejectedRef.current = true;
      }
    } catch {
      // presence is best-effort only
    }
  }, [isPlatformUser]);

  const handleEvent = useCallback((raw: unknown, transportCursor?: string) => {
    const parsed = eventSchema.safeParse(raw);
    if (!parsed.success) return;
    const event = parsed.data as ActivityEvent;
    const cursor = transportCursor?.trim() || event.id?.trim();
    if (!cursor) return;

    try { window.localStorage.setItem(lastEventKey, cursor); } catch { /* A blocked cursor store must not suppress live updates. */ }
    if (deliveredEventIds.current.has(event.id)) return;
    deliveredEventIds.current.add(event.id);
    if (deliveredEventIds.current.size > MAX_ACTIVITY) {
      deliveredEventIds.current.delete(deliveredEventIds.current.values().next().value!);
    }
    setStatus("live");
    setLastUpdated(new Date(Date.parse(event.timestamp) || Date.now()));
    setStaleSeconds(0);
    setActivity((prev) => [event, ...prev].slice(0, MAX_ACTIVITY));
    playNotificationChirp();
    void pushDesktopNotification("Realtime event", `${event.type} ${event.action}`);
    queryClient.invalidateQueries({ queryKey: ["activity-history", ctx.amoCode || "unknown", ctx.department || "quality"] });
    const markers = realtimeQueryMarkers(event);
    const invalidatesQms = markers.includes("qms");
    if (invalidatesQms) {
      // Bridge to Quality audit workspaces so they do not open a second /api/events stream.
      publishQmsRealtimeEvent({ id: event.id, event: event.type, data: event });
      // Audit occurrence pages scope their own invalidation via the bridge. Elsewhere,
      // debounce one active refetch instead of immediate triple invalidation.
      const onAuditOccurrence = /\/(?:quality|qms)\/audits\/[^/]+\/(?:setup|prepare|live|closing|follow-up|archive)/i.test(
        window.location.pathname,
      );
      if (!onAuditOccurrence) schedulePortalInvalidate(markers);
    } else {
      if (markers.length) schedulePortalInvalidate(markers);
    }
  }, [ctx.amoCode, ctx.department, lastEventKey, queryClient, schedulePortalInvalidate]);

  const connectSse = useCallback(() => {
    controllerRef.current?.abort();
    if (isPlatformUser || isLoginSurface()) {
      setStatus("offline");
      setBrokerState("offline");
      publishQmsRealtimeState("offline");
      return;
    }
    const token = getToken();
    if (!token) {
      setStatus("offline");
      publishQmsRealtimeState("offline");
      return;
    }
    if (!isPortalReady()) {
      setStatus("offline");
      setIsOnline(false);
      publishQmsRealtimeState("offline");
      return;
    }

    let persisted: string | null = null;
    try { persisted = window.localStorage.getItem(lastEventKey); } catch { /* Replay can reconnect without a stored cursor. */ }
    setStatus("syncing");
    publishQmsRealtimeState("reconnecting");
    const controller = new AbortController();
    controllerRef.current = controller;

    void (async () => {
      try {
        const qs = new URLSearchParams();
        if (persisted) qs.set("lastEventId", persisted);
        const url = `${getApiBaseUrl()}/api/events${qs.toString() ? `?${qs.toString()}` : ""}`;
        const res = await fetch(url, {
          method: "GET",
          signal: controller.signal,
          credentials: "include",
          headers: { Accept: "text/event-stream", Authorization: `Bearer ${token}`, "Cache-Control": "no-cache" },
        });
        if (!res.ok || !res.body) throw new RealtimeHttpError(`SSE connect failed: ${res.status}`, res.status);

        retryCount.current = 0;
        setStatus("live");
        publishQmsRealtimeState("connected");
        setIsOnline(true);
        setLastUpdated(serverNow());
        setStaleSeconds(0);

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let splitIndex = buffer.indexOf("\n\n");
          while (splitIndex >= 0) {
            const block = buffer.slice(0, splitIndex);
            buffer = buffer.slice(splitIndex + 2);
            const parsedBlock = parseSseBlock(block);
            if (parsedBlock?.event === "reset") {
              try { window.localStorage.removeItem(lastEventKey); } catch { /* Optional cursor storage. */ }
              clearApiResponseCache();
              void queryClient.invalidateQueries({ refetchType: "active" });
              let resetPayload: unknown = { type: "reset" };
              try { resetPayload = JSON.parse(parsedBlock.data); } catch { /* keep default */ }
              publishQmsRealtimeEvent({ event: "reset", data: resetPayload });
            } else if (parsedBlock) {
              try { handleEvent(JSON.parse(parsedBlock.data), parsedBlock.id); } catch { /* noop */ }
            }
            splitIndex = buffer.indexOf("\n\n");
          }
        }

        if (!controller.signal.aborted) {
          setStatus("offline");
          publishQmsRealtimeState("reconnecting");
          reconnectTimer.current = window.setTimeout(() => connectRef.current(), 1500);
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        setStatus("offline");
        publishQmsRealtimeState("reconnecting");
        if (err instanceof RealtimeHttpError && (err.status === 401 || err.status === 403)) {
          publishQmsRealtimeState("offline");
          reconnectTimer.current = window.setTimeout(() => connectRef.current(), 30_000);
          return;
        }
        if (!isPortalReady()) {
          publishQmsRealtimeState("offline");
          return;
        }
        const retryDelay = Math.min(15000, 2000 * 2 ** retryCount.current);
        retryCount.current += 1;
        reconnectTimer.current = window.setTimeout(() => connectRef.current(), retryDelay);
      }
    })();
  }, [handleEvent, isPlatformUser, lastEventKey, serverNow]);

  const reconnectNow = useCallback(() => {
    retryCount.current = 0;
    controllerRef.current?.abort();
    connectRef.current();
  }, []);

  useEffect(() => {
    return onSessionEvent((detail) => {
      if (!isRealtimeEnabled()) return;
      if (detail.type === "activity" && detail.at) {
        lastPortalActivityRef.current = detail.at;
        if (presenceStateRef.current === "away") void sendPresenceHeartbeat("online", detail.reason || "activity");
      }

      if (detail.type === "authenticated") {
        retryCount.current = 0;
        presenceAuthRejectedRef.current = false;

        mqttRef.current?.disconnect();
        mqttRef.current = null;
        if (isPlatformUser) {
          controllerRef.current?.abort();
          setStatus("offline");
          setBrokerState("offline");
          return;
        }
        if (!isRealtimeEnabled()) {
          controllerRef.current?.abort();
          setStatus("offline");
          setBrokerState("offline");
          return;
        }

        reconnectNow();

        mqttRef.current = new RealtimeMqttClient({
          onState: (state) => {
            setBrokerState(state);
            if (state === "connected") {
              frozenClockRef.current = null;
              void syncServerTime();
            } else if (frozenClockRef.current === null) {
              frozenClockRef.current = Date.now() + clockOffsetMsRef.current;
            }
          },
          onMessage: () => setLastUpdated(serverNow()),
          onUnavailable: () => setBrokerState("offline"),
        });
        void mqttRef.current.connect();
      }

      if (detail.type === "expired" || detail.type === "idle-logout" || detail.type === "manual-logout") {
        presenceAuthRejectedRef.current = true;
        controllerRef.current?.abort();
        mqttRef.current?.disconnect();
        mqttRef.current = null;
        setStatus("offline");
        setBrokerState("offline");
      }
    });
  }, [isPlatformUser, reconnectNow, serverNow, sendPresenceHeartbeat, syncServerTime]);

  useEffect(() => {
    connectRef.current = connectSse;

    if (getToken()) {
      if (isPlatformUser || isLoginSurface()) {
        controllerRef.current?.abort();
        setStatus("offline");
        setBrokerState("offline");
        return () => {
          controllerRef.current?.abort();
          if (reconnectTimer.current) window.clearTimeout(reconnectTimer.current);
        };
      }
      if (!isRealtimeEnabled()) {
        controllerRef.current?.abort();
        setStatus("offline");
        setBrokerState("offline");
        return () => {
          controllerRef.current?.abort();
          if (reconnectTimer.current) window.clearTimeout(reconnectTimer.current);
        };
      }
      connectSse();
      if (!isRealtimeEnabled()) {
        setBrokerState("offline");
        return () => {
          controllerRef.current?.abort();
          if (reconnectTimer.current) window.clearTimeout(reconnectTimer.current);
        };
      }
      mqttRef.current = new RealtimeMqttClient({
        onState: (state) => {
          setBrokerState(state);
          if (state === "connected") {
            frozenClockRef.current = null;
            void syncServerTime();
          } else if (frozenClockRef.current === null) {
            frozenClockRef.current = Date.now() + clockOffsetMsRef.current;
          }
        },
        onMessage: () => setLastUpdated(serverNow()),
        onUnavailable: () => setBrokerState("offline"),
      });
      void mqttRef.current.connect();
    } else {
      setStatus("offline");
      setBrokerState("offline");
    }

    return () => {
      controllerRef.current?.abort();
      mqttRef.current?.disconnect();
      if (reconnectTimer.current) window.clearTimeout(reconnectTimer.current);
      if (qmsInvalidateTimerRef.current != null) {
        window.clearTimeout(qmsInvalidateTimerRef.current);
        qmsInvalidateTimerRef.current = null;
      }
    };
  }, [connectSse, isPlatformUser, serverNow, syncServerTime]);

  useEffect(() => {
    if (staleIntervalRef.current) window.clearInterval(staleIntervalRef.current);
    if (!isStale) {
      setStaleSeconds(0);
      return;
    }
    staleIntervalRef.current = window.setInterval(() => setStaleSeconds((prev) => prev + 1), 1000);
    return () => {
      if (staleIntervalRef.current) window.clearInterval(staleIntervalRef.current);
    };
  }, [isStale]);


  useEffect(() => {
    setCurrentTime(serverNow());
    const timer = window.setInterval(() => setCurrentTime(serverNow()), 1000);
    return () => window.clearInterval(timer);
  }, [serverNow, clockSource]);

  useEffect(() => {
    return onPortalConnectivityChange((next) => {
      const ready = next.state === "ONLINE";
      setIsOnline(ready);
      setBackendHealth(ready ? "ok" : "degraded");
      if (ready) {
        const recoveredPresence = (
          (typeof document !== "undefined" && document.hidden)
          || Date.now() - lastPortalActivityRef.current > 60_000
        ) ? "away" : "online";
        void sendPresenceHeartbeat(recoveredPresence, "server-recovered");
        reconnectNow();
        void syncServerTime();
      } else {
      setStatus("offline");
      setBrokerState("offline");
      controllerRef.current?.abort();
      if (frozenClockRef.current === null) frozenClockRef.current = Date.now() + clockOffsetMsRef.current;
      }
    });
  }, [reconnectNow, sendPresenceHeartbeat, syncServerTime]);

  useEffect(() => {
    const refreshHealth = async () => {
      try {
        const health = await fetchHealthz();
        setBackendHealth(health.status === "ok" ? "ok" : "degraded");
      } catch {
        setBackendHealth("degraded");
      }
    };

    const hasToken = !!getToken();
    const kickoff = () => {
      if (hasToken) {
        void syncServerTime();
      }
      void refreshHealth();
    };
    const initialTimer = window.setTimeout(kickoff, hasToken ? 2500 : 1000);
    return () => {
      window.clearTimeout(initialTimer);
    };
  }, [syncServerTime]);

  useEffect(() => {
    if (isPlatformUser || isLoginSurface() || !getToken() || !isRealtimeEnabled()) return;

    const resolvePresenceState = (): "online" | "away" => {
      if (typeof document !== "undefined" && document.hidden) return "away";
      return Date.now() - lastPortalActivityRef.current > 60_000 ? "away" : "online";
    };

    const pushPresence = (reason = "heartbeat", keepalive = false) => {
      void sendPresenceHeartbeat(resolvePresenceState(), reason, keepalive);
    };

    pushPresence("start");
    const timer = window.setInterval(() => pushPresence("heartbeat"), 30_000);
    const handleVisibility = () => pushPresence("visibility");
    const handlePageHide = () => {
      void sendPresenceHeartbeat("away", "pagehide", true);
    };
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("beforeunload", handlePageHide);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("beforeunload", handlePageHide);
    };
  }, [isPlatformUser, sendPresenceHeartbeat]);

  const refreshData = useCallback(() => {
    queryClient.invalidateQueries();
    reconnectNow();
  }, [queryClient, reconnectNow]);

  const triggerSync = useCallback(() => refreshData(), [refreshData]);

  const value = useMemo(
    () => ({
      status,
      brokerState,
      backendHealth,
      lastGoodServerTime,
      lastClockSyncAt,
      lastUpdated,
      currentTime,
      activity,
      isStale,
      staleSeconds,
      isOnline,
      clockSource,
      refreshData,
      triggerSync,
    }),
    [status, brokerState, backendHealth, lastGoodServerTime, lastClockSyncAt, lastUpdated, currentTime, activity, isStale, staleSeconds, isOnline, clockSource, refreshData, triggerSync]
  );

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
};
