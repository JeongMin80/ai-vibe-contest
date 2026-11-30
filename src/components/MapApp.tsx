"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { LAYERS, loadFacilities, type FacilityData, type LayerId } from "@/lib/facilities";
import { DEFAULT_REGION, REGIONS, regionById, regionOf, type RegionId } from "@/lib/regions";
import { FLAG_STREETLIGHT, distM, findRoute, loadGraph, nearestNode, sameRoute, type Graph, type Route } from "@/lib/routing";
import { ARRIVE_M, OFF_ROUTE_M, buildLine, darkAhead, lateCheck, locate, segmentAt, type RouteLine } from "@/lib/navigation";
import NavPanel, { type NavState } from "./NavPanel";
import type { Point } from "./MapView";
import {
  findNear,
  getPlacesServerSnapshot,
  getPlacesSnapshot,
  removePlace,
  subscribePlaces,
  upsertPlace,
  writePlaces,
} from "@/lib/savedPlaces";
import MyPlaces from "./MyPlaces";
import PlaceField from "./PlaceField";
import RouteResult from "./RouteResult";
import { arriveText, departText, encodeShare, lateText, parseShare } from "@/lib/share";
import { isNight } from "@/lib/sun";
import NightToggle from "./NightToggle";
import Onboarding from "./Onboarding";
import SafeNearby from "./SafeNearby";
import ReportPanel from "./ReportPanel";
import { fetchReports, reportPenalties, type Report } from "@/lib/reports";
import { buzz, getVoiceOn, getVoiceServer, pickCue, setVoiceOn, speak, startText, stopVoice, subscribeVoice } from "@/lib/voice";

// Leaflet은 브라우저에서만 동작하므로 서버 렌더링을 끕니다.
const MapView = dynamic(() => import("./MapView"), {
  ssr: false,
  loading: () => <div className="absolute inset-0 grid place-items-center text-muted">지도를 불러오는 중…</div>,
});

type Field = "from" | "to";

// 처음 안내를 봤는지 (이 기기에 저장). 저장소를 못 쓰면 다시 보지 않도록 메모리에도 기억합니다.
const ONBOARD_KEY = "hwanhangil.onboarded.v1";
let onboardDismissed = false;
const onboardListeners = new Set<() => void>();
function subscribeOnboard(cb: () => void) {
  onboardListeners.add(cb);
  return () => {
    onboardListeners.delete(cb);
  };
}
function getOnboarded() {
  if (onboardDismissed) return true;
  try {
    return window.localStorage.getItem(ONBOARD_KEY) === "1";
  } catch {
    return true;
  }
}
// 서버 렌더링 때는 숨겨 두고, 브라우저에서 처음 온 사람에게만 보여줍니다
const getOnboardedServer = () => true;
// 지금이 밤인지 (전주 일몰·일출 기준). 1분마다 다시 확인합니다. 서버 렌더링 때는 낮으로 둡니다.
const JEONJU: [number, number] = [35.82, 127.15];
function subscribeMinute(cb: () => void) {
  const id = setInterval(cb, 60_000);
  return () => clearInterval(id);
}
const getNightNow = () => isNight(new Date(), ...JEONJU);
const getNightServer = () => false;

// 인터넷 연결 상태 (끊기면 안내 띠를 보여 줌). 서버 렌더링 때는 연결된 것으로 둡니다.
function subscribeOnline(cb: () => void) {
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
}
const getOnline = () => navigator.onLine;
const getOnlineServer = () => true;

function finishOnboarding() {
  onboardDismissed = true;
  try {
    window.localStorage.setItem(ONBOARD_KEY, "1");
  } catch {}
  onboardListeners.forEach((l) => l());
}
export type Level = "low" | "mid" | "high";
// 실험 근거: scripts/tune-weights.mjs (개발기록.md 참고)
export const LEVEL_WEIGHT: Record<Level, number> = { low: 1.5, mid: 3, high: 12 };
const LEVEL_LABEL: Record<Level, string> = { low: "조금", mid: "보통", high: "최대" };
/** 첫 화면의 예시 경로 (낮·밤 모두 최단 경로보다 어두운 길이 약 400m 짧고 걷는 시간은 거의 같음) */
const EXAMPLE_ROUTE = `/?${new URLSearchParams({ f: "35.8068,127.1508,전주교육대학교", t: "35.8168,127.1528,한옥마을 은행로", l: "mid" })}`;

export default function MapApp() {
  const [data, setData] = useState<FacilityData | null>(null);
  const [visible, setVisible] = useState<Record<LayerId, boolean>>({ cctv: true, lamp: true, street: true, bell: true });
  const [graph, setGraph] = useState<Graph | null>(null);
  const [mode, setMode] = useState<"browse" | "route">("browse");
  const [from, setFrom] = useState<Point | null>(null);
  const [to, setTo] = useState<Point | null>(null);
  const [picking, setPicking] = useState<Field | null>(null);
  const [level, setLevel] = useState<Level>("mid");
  const [message, setMessage] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  /** 길 안내 중이면 상태, 아니면 null */
  const [nav, setNav] = useState<NavState | null>(null);
  /** 음성 안내 켜기·끄기(이 기기에 저장)와 이미 말한 알림 */
  const voiceOn = useSyncExternalStore(subscribeVoice, getVoiceOn, getVoiceServer);
  const spokenRef = useRef<Set<string>>(new Set());
  /** 늦어짐 확인("괜찮으세요?"): 안내 시작 시각, 예상 시간(분), 마지막으로 "괜찮아요"를 누른 시각 */
  const navClockRef = useRef<{ startedAt: number; expected: number; okAt: number | null } | null>(null);
  const [late, setLate] = useState(false);
  const lateRef = useRef(false);
  /** 시민 제보: 최근 제보 목록, 제보 작성 중 상태, 고마움 알림 */
  const [reports, setReports] = useState<Report[]>([]);
  const [reporting, setReporting] = useState<{
    pos: { lat: number; lng: number } | null;
    picking: boolean;
    locating: boolean;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** 지금 보는 지역 (전주·군산·제주). 지역마다 시설·도로 데이터가 따로 있습니다 */
  const [regionId, setRegionId] = useState<RegionId>(DEFAULT_REGION.id);
  const region = regionById(regionId);
  const regionRef = useRef<RegionId>(DEFAULT_REGION.id);
  const graphPromises = useRef(new Map<RegionId, Promise<Graph>>());
  // 비동기 콜백(현재 위치 등)에서도 최신 출발·도착을 보도록
  const fromRef = useRef<Point | null>(null);
  const toRef = useRef<Point | null>(null);
  useEffect(() => {
    fromRef.current = from;
    toRef.current = to;
  }, [from, to]);

  // 내 장소: 이 기기의 저장소에서 읽음 (서버 렌더링 때는 빈 목록)
  const places = useSyncExternalStore(subscribePlaces, getPlacesSnapshot, getPlacesServerSnapshot);
  const home = places.find((p) => p.home) ?? null;
  const onboarded = useSyncExternalStore(subscribeOnboard, getOnboarded, getOnboardedServer);
  // 밤 모드: 기본은 일몰·일출로 자동, 사용자가 누르면 그 값으로 고정
  const nightNow = useSyncExternalStore(subscribeMinute, getNightNow, getNightServer);
  const [nightOverride, setNightOverride] = useState<boolean | null>(null);
  const night = nightOverride ?? nightNow;
  /** "어디로 가세요?"로 들어오면 도착지 검색칸에 바로 커서 */
  const [focusTo, setFocusTo] = useState(false);
  // 휴대폰: 경로를 찾으면 아래 창을 접어 지도를 넓게 (펼치면 입력칸·두 경로 비교가 보임)
  const [sheetOpen, setSheetOpen] = useState(false);
  const online = useSyncExternalStore(subscribeOnline, getOnline, getOnlineServer);
  /** 데이터를 못 받았을 때 안내 (다시 시도 버튼과 함께 보여 줌) */
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    loadFacilities(regionId)
      .then((d) => {
        if (!alive) return;
        setData(d);
        setLoadError(null);
      })
      .catch(() => alive && setLoadError("안전시설 데이터를 받지 못했어요."));
    return () => {
      alive = false;
    };
  }, [regionId, reloadKey]);

  // 최근 시민 제보 (실패해도 지도·경로는 그대로 쓸 수 있게 조용히 넘어감)
  const loadReports = useCallback(() => {
    const id = regionId;
    fetchReports(regionById(id).area)
      .then((r) => regionRef.current === id && setReports(r))
      .catch(() => {});
  }, [regionId]);
  useEffect(() => {
    loadReports();
  }, [loadReports]);

  const locateForReport = () => {
    if (!("geolocation" in navigator)) return;
    setReporting((r) => r && { ...r, locating: true, picking: false });
    navigator.geolocation.getCurrentPosition(
      (p) => setReporting((r) => r && { ...r, locating: false, pos: { lat: p.coords.latitude, lng: p.coords.longitude } }),
      () => {
        setReporting((r) => r && { ...r, locating: false, picking: true });
        setMessage("현재 위치를 찾지 못했어요. 지도에서 제보할 곳을 눌러 주세요.");
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  /** 그 지역의 도로 데이터 (한 번 받으면 지역별로 기억) */
  const ensureGraph = useCallback((id: RegionId = regionRef.current) => {
    let p = graphPromises.current.get(id);
    if (!p) {
      p = loadGraph(id);
      graphPromises.current.set(id, p);
      p.catch(() => {
        graphPromises.current.delete(id);
        if (regionRef.current === id) setLoadError("도로 데이터를 받지 못해 경로를 찾을 수 없어요.");
      });
    }
    p.then((g) => {
      if (regionRef.current === id) setGraph(g);
    }).catch(() => {});
    return p;
  }, []);

  /** 못 받은 데이터 다시 받기 */
  const retryLoad = useCallback(() => {
    setLoadError(null);
    setReloadKey((k) => k + 1);
    void ensureGraph();
  }, [ensureGraph]);
  // 인터넷이 다시 연결되면, 못 받은 데이터가 있을 때 자동으로 다시 시도
  useEffect(() => {
    if (!loadError) return;
    window.addEventListener("online", retryLoad);
    return () => window.removeEventListener("online", retryLoad);
  }, [loadError, retryLoad]);

  /** 다른 지역으로 옮기기: 지도·데이터를 바꾸고, 그 지역에 없는 출발·도착은 지웁니다 */
  const switchRegion = useCallback(
    (id: RegionId) => {
      if (regionRef.current === id) return;
      regionRef.current = id;
      setRegionId(id);
      setData(null);
      setGraph(null);
      setReports([]);
      setNav(null);
      setFrom(null);
      setTo(null);
      fromRef.current = null;
      toRef.current = null;
      void ensureGraph(id);
    },
    [ensureGraph]
  );

  // 도로 데이터는 지도가 뜬 뒤 미리 받아 둡니다 (큰길 조명 표시 + 경로 찾기를 바로 쓰도록)
  useEffect(() => {
    const t = setTimeout(() => void ensureGraph(), 800);
    return () => clearTimeout(t);
  }, [ensureGraph]);

  const startRouteMode = () => {
    setMode("route");
    setMessage(null);
    if (!from) setPicking("from");
    void ensureGraph();
  };

  /** 🔍 어디로 가세요?: 도착지 검색부터, 출발지는 현재 위치로 자동 */
  const startWhereTo = () => {
    setMode("route");
    setMessage(null);
    setPicking("to");
    setFocusTo(true);
    void ensureGraph();
    if (!fromRef.current) locateMe("from");
  };

  const closeRouteMode = () => {
    setFocusTo(false);
    setNav(null);
    setMode("browse");
    setPicking(null);
    setFrom(null);
    setTo(null);
    setMessage(null);
    setSheetOpen(false);
  };

  /** 좌표를 가장 가까운 길에 붙여서 출발/도착으로 지정 */
  const setPoint = useCallback(
    async (field: Field, lat: number, lng: number, label: string) => {
      const r = regionOf(lat, lng, 0.005);
      if (!r) {
        setMessage(`서비스 지역(${REGIONS.map((x) => x.name).join("·")} 대학가) 밖이에요. 지도에서 길 가까운 곳을 눌러 주세요.`);
        return;
      }
      if (r.id !== regionRef.current) {
        // 현재 위치가 다른 지역이면, 이미 고른 도착지(예: 집)를 지우지 않고 알려만 줍니다
        const other = field === "from" ? toRef.current : fromRef.current;
        if (label === "현재 위치" && other) {
          setMessage(`지금 위치는 ${r.name}이라 ${regionById(regionRef.current).name}까지 걸어가는 길은 찾을 수 없어요. 출발지를 지도에서 골라 주세요.`);
          return;
        }
        switchRegion(r.id);
      }
      const g = await ensureGraph(r.id);
      const near = nearestNode(g, lat, lng);
      if (!near) {
        setMessage(`${r.name} 서비스 지역 밖이거나 길에서 너무 멀어요. 지도에서 길 가까운 곳을 눌러 주세요.`);
        return;
      }
      setMessage(null);
      setSheetOpen(false);
      const p = { lat: g.lat[near.node], lng: g.lng[near.node], label, orig: { lat, lng } };
      if (field === "from") {
        setFrom(p);
        fromRef.current = p;
      } else {
        setTo(p);
        toRef.current = p;
      }
      // 다음에 채울 칸으로 자동 이동
      const other = field === "from" ? toRef.current : fromRef.current;
      setPicking(other ? null : field === "from" ? "to" : "from");
    },
    [ensureGraph, switchRegion]
  );

  // 공유받은 링크(?f=…&t=…&l=…)로 들어왔으면 그 경로를 바로 엽니다 (처음 한 번)
  useEffect(() => {
    const shared = parseShare(window.location.search);
    if (!shared.to) return;
    const dest = shared.to;
    const t = setTimeout(async () => {
      setMode("route");
      setMessage(null);
      if (shared.level) setLevel(shared.level);
      if (shared.from) await setPoint("from", shared.from.lat, shared.from.lng, shared.from.label);
      await setPoint("to", dest.lat, dest.lng, dest.label);
      // 주소창은 깔끔하게 (새로고침해도 다시 열리지 않게)
      window.history.replaceState(null, "", window.location.pathname);
    }, 0);
    return () => clearTimeout(t);
  }, [setPoint]);

  /** 🏠 집으로 안심 귀가: 도착지 = 집, 출발지 = 현재 위치 */
  const goHome = () => {
    if (!home) return;
    const hr = regionOf(home.lat, home.lng, 0.005);
    if (hr) switchRegion(hr.id);
    setMode("route");
    setMessage(null);
    const h = { lat: home.lat, lng: home.lng, label: `🏠 ${home.name}` };
    setTo(h);
    toRef.current = h;
    setFrom(null);
    fromRef.current = null;
    setPicking("from");
    void ensureGraph();
    locateMe("from");
  };

  const savePlace = (name: string, isHome: boolean) => {
    const t = to ?? from;
    if (!t) return;
    const ok = writePlaces(upsertPlace(places, { name, home: isHome, lat: (t.orig ?? t).lat, lng: (t.orig ?? t).lng }));
    if (!ok) setMessage("이 브라우저에서는 저장할 수 없어서, 창을 닫으면 사라져요.");
  };

  const onMapPick = useCallback(
    (lat: number, lng: number) => {
      // 길 안내 중에는 지도를 눌러도 출발·도착이 바뀌지 않게
      // 제보 위치를 고르는 중이면 그 위치로
      if (reporting?.picking) {
        setReporting({ ...reporting, pos: { lat, lng }, picking: false });
        return;
      }
      if (mode !== "route" || nav) return;
      const field: Field | null = picking ?? (!from ? "from" : !to ? "to" : null);
      if (!field) return;
      void setPoint(field, lat, lng, "지도에서 고른 곳");
    },
    [mode, nav, picking, from, to, setPoint, reporting]
  );

  const locateMe = (field: Field) => {
    if (!("geolocation" in navigator)) {
      setMessage("이 브라우저에서는 현재 위치를 쓸 수 없어요.");
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        void setPoint(field, pos.coords.latitude, pos.coords.longitude, "현재 위치");
      },
      (err) => {
        setLocating(false);
        setMessage(
          err.code === err.PERMISSION_DENIED
            ? "위치 권한이 꺼져 있어요. 지도에서 직접 골라 주세요."
            : "현재 위치를 찾지 못했어요. 지도에서 직접 골라 주세요."
        );
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const swap = () => {
    setFrom(to);
    setTo(from);
    setSheetOpen(false);
  };

  // 제보 근처 길의 비용 배수 (어두움·고장·불안은 안심 경로만, 공사는 모든 경로)
  const penalties = useMemo(() => (graph && reports.length ? reportPenalties(graph, reports) : undefined), [graph, reports]);

  // 경로 계산 (출발·도착·안전 정도가 바뀔 때마다)
  const routes = useMemo(() => {
    if (!graph || !from || !to) return null;
    const a = nearestNode(graph, from.lat, from.lng);
    const b = nearestNode(graph, to.lat, to.lng);
    if (!a || !b) return null;
    const short = findRoute(graph, a.node, b.node, 0, { penalties });
    const safe = findRoute(graph, a.node, b.node, LEVEL_WEIGHT[level], { night, penalties });
    if (!short || !safe) return { short: null, safe: null, same: false, failed: true };
    return { short, safe, same: sameRoute(short, safe), failed: false };
  }, [graph, from, to, level, night, penalties]);

  // 큰길 조명(추정)은 도로 데이터에서 계산한 구간 수
  const streetLitCount = useMemo(
    () => (graph ? graph.raw.edges.reduce((n, e) => n + (e[5] & FLAG_STREETLIGHT ? 1 : 0), 0) : 0),
    [graph]
  );

  const counts = useMemo(
    () =>
      ({
        cctv: data?.cctv.length ?? 0,
        lamp: data?.lamp.length ?? 0,
        street: streetLitCount,
        bell: data?.bell.length ?? 0,
      }) satisfies Record<LayerId, number>,
    [data, streetLitCount]
  );

  const shownSafe: Route | null = routes?.safe ?? null;
  const shownShort: Route | null = routes && !routes.same ? routes.short : null;

  // ---------- 길 안내 ----------
  const navActive = nav !== null;
  const hasResult = !!(routes?.safe && routes.short);
  const compact = hasResult && !sheetOpen;
  const line = useMemo(() => (routes?.safe ? buildLine(routes.safe) : null), [routes]);
  const lineRef = useRef<RouteLine | null>(null);
  useEffect(() => {
    lineRef.current = line;
  }, [line]);

  // 안내 중에는 위치를 계속 받아서 경로 위 위치·이탈·도착을 계산
  useEffect(() => {
    if (!navActive || !("geolocation" in navigator)) return;
    const id = navigator.geolocation.watchPosition(
      (pos) => {
        const me = { lat: pos.coords.latitude, lng: pos.coords.longitude, acc: pos.coords.accuracy ?? 30 };
        const l = lineRef.current;
        const dest = toRef.current;
        setNav((prev) => {
          if (!prev) return prev;
          const p = l ? locate(l, me.lat, me.lng) : { along: prev.along, offset: 0 };
          // GPS 오차만큼은 봐줌 (최대 30m)
          const off = p.offset > OFF_ROUTE_M + Math.min(me.acc, 30);
          const arrived =
            prev.arrived ||
            (!!dest && distM(me.lat, me.lng, dest.lat, dest.lng) < ARRIVE_M) ||
            (!!dest?.orig && distM(me.lat, me.lng, dest.orig.lat, dest.orig.lng) < ARRIVE_M) ||
            (!!l && l.total - p.along < ARRIVE_M && p.offset < OFF_ROUTE_M);
          return { ...prev, me, along: p.along, offset: p.offset, offCount: off ? prev.offCount + 1 : 0, arrived, error: null };
        });
      },
      (err) =>
        setNav((prev) =>
          prev && {
            ...prev,
            error:
              err.code === err.PERMISSION_DENIED
                ? "위치 권한이 꺼져 있어요. 브라우저 설정에서 이 사이트의 위치를 허용해 주세요."
                : "현재 위치를 찾지 못했어요. 하늘이 보이는 곳에서 잠시 기다려 주세요.",
          }
        ),
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 15000 }
    );
    // 걷는 동안 화면이 꺼지지 않게 (지원하는 브라우저만)
    let lock: WakeLockSentinel | null = null;
    let cancelled = false;
    if ("wakeLock" in navigator) {
      navigator.wakeLock
        .request("screen")
        .then((l) => {
          if (cancelled) void l.release();
          else lock = l;
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
      navigator.geolocation.clearWatch(id);
      void lock?.release().catch(() => {});
    };
  }, [navActive]);

  // ---------- 가까운 안전한 곳 ----------
  const [safe, setSafe] = useState<{ origin: { lat: number; lng: number } | null; locating: boolean; error: string | null } | null>(
    null
  );

  const openSafe = () => {
    // 길 안내 중이면 이미 아는 위치를 바로 씀
    if (nav?.me) {
      setSafe({ origin: { lat: nav.me.lat, lng: nav.me.lng }, locating: false, error: null });
      return;
    }
    if (!("geolocation" in navigator)) {
      setSafe({ origin: null, locating: false, error: "이 브라우저에서는 현재 위치를 쓸 수 없어요. 위급하면 112에 전화하세요." });
      return;
    }
    setSafe({ origin: null, locating: true, error: null });
    navigator.geolocation.getCurrentPosition(
      (pos) => setSafe((s) => s && { origin: { lat: pos.coords.latitude, lng: pos.coords.longitude }, locating: false, error: null }),
      (err) =>
        setSafe(
          (s) =>
            s && {
              origin: null,
              locating: false,
              error:
                err.code === err.PERMISSION_DENIED
                  ? "위치 권한이 꺼져 있어 주변을 찾을 수 없어요. 위급하면 112에 전화하세요."
                  : "현재 위치를 찾지 못했어요. 위급하면 112에 전화하세요.",
            }
        ),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  /** 고른 안전한 곳까지 안심 경로: 출발 = 지금 위치 */
  const routeToSafe = async (lat: number, lng: number, name: string) => {
    const origin = safe?.origin;
    setSafe(null);
    setNav(null);
    setMode("route");
    setMessage(null);
    if (origin) await setPoint("from", origin.lat, origin.lng, "현재 위치");
    await setPoint("to", lat, lng, name);
  };

  /** 휴대폰이면 공유창(카카오톡·문자 등), 아니면 복사 */
  // inline: 링크를 글 안에 붙여서 보냄. 아이폰에서 카카오톡 등으로 보낼 때 글과 링크를 따로 주면
  // 글이 빠지고 링크만 가는 경우가 있어, 문장이 중요한 가족 알림은 이렇게 보냅니다
  const sendShare = async (text: string, url?: string, inline = false): Promise<"shared" | "copied" | "failed"> => {
    if (typeof navigator.share === "function") {
      try {
        await navigator.share(url && !inline ? { title: "환한길 · 밤길 안심 경로", text, url } : { text: url ? `${text}\n${url}` : text });
        return "shared";
      } catch (e) {
        // 사용자가 공유창을 닫은 경우는 실패로 보지 않음
        if ((e as Error).name === "AbortError") return "shared";
      }
    }
    try {
      await navigator.clipboard.writeText(url ? `${text}
${url}` : text);
      return "copied";
    } catch {
      return "failed";
    }
  };

  const routeUrl = () => (from && to ? `${window.location.origin}/?${encodeShare({ from, to, level })}` : undefined);

  /** 경로 공유 */
  const shareRoute = async () => {
    if (!from || !to) return "failed" as const;
    const mins = routes?.safe?.minutes;
    return sendShare(`환한길 안심 경로: ${from.label} → ${to.label}${mins ? ` (걸어서 약 ${mins}분)` : ""}`, routeUrl());
  };

  /** 안심 귀가 알림: 가족·친구에게 출발(도착 예정 시각 + 경로 링크)·도착을 알림 */
  const notifyFamily = (kind: "depart" | "arrive" | "late", minutes: number) => {
    const dest = to?.label ?? "도착지";
    if (kind === "late") {
      // 지금 위치 링크: 받는 사람이 열면 그 위치까지 안심 경로가 보임
      const me = nav?.me;
      const here = me ? `${window.location.origin}/?${encodeShare({ to: { lat: me.lat, lng: me.lng, label: "친구의 지금 위치" } })}` : routeUrl();
      return sendShare(lateText(dest), here, true);
    }
    return kind === "depart" ? sendShare(departText(dest, minutes), routeUrl(), true) : sendShare(arriveText(dest));
  };

  const startNav = () => {
    if (!("geolocation" in navigator)) {
      setMessage("이 브라우저에서는 현재 위치를 쓸 수 없어서 길 안내를 할 수 없어요.");
      return;
    }
    setMessage(null);
    setPicking(null);
    setNav({ me: null, along: 0, offset: 0, offCount: 0, arrived: false, follow: true, error: null });
    spokenRef.current = new Set();
    navClockRef.current = { startedAt: Date.now(), expected: line ? Math.max(1, Math.round(line.total / 75)) : 15, okAt: null };
    lateRef.current = false;
    setLate(false);
    // 버튼을 누른 순간에 말해야 아이폰(사파리)에서도 이후 음성 안내가 나옵니다
    if (voiceOn && line) speak(startText(to?.label ?? "도착지", line.total));
  };

  const reroute = () => {
    if (!nav?.me) return;
    void setPoint("from", nav.me.lat, nav.me.lng, "현재 위치");
    setNav((p) => p && { ...p, offCount: 0, along: 0, follow: true });
    spokenRef.current = new Set();
  };

  const navSegment = nav && line && shownSafe ? segmentAt(shownSafe, line, nav.along) : null;
  const navDark = nav && line && shownSafe ? darkAhead(shownSafe, line, nav.along) : null;

  // 늦어짐 확인: 예상보다 한참 늦으면 "괜찮으세요?"를 묻고 소리·진동으로 알림 (30초마다 확인)
  const navWalking = !!nav && !nav.arrived;
  useEffect(() => {
    if (!navWalking) return;
    const tick = () => {
      const c = navClockRef.current;
      if (!c) return;
      const ask = lateCheck(c.startedAt, c.expected, Date.now(), c.okAt);
      // 처음 물을 때만 소리·진동 (상태 갱신 함수 밖에서 해야 두 번 울리지 않음)
      if (ask && !lateRef.current && voiceOn) {
        speak("예상보다 늦어지고 있어요. 괜찮으세요?");
        buzz([300, 120, 300, 120, 300]);
      }
      lateRef.current = ask;
      setLate(ask);
    };
    const id = window.setInterval(tick, 30_000);
    return () => window.clearInterval(id);
  }, [navWalking, voiceOn]);
  const lateOk = () => {
    if (navClockRef.current) navClockRef.current.okAt = Date.now();
    lateRef.current = false;
    setLate(false);
  };

  // 음성·진동 안내: 주머니에 넣고 걸어도 이탈·어두운 길·도착을 알 수 있게
  const destLabel = to?.label ?? "도착지";
  useEffect(() => {
    if (!nav?.me) return;
    const { cue, spoken } = pickCue(
      { arrived: nav.arrived, offRoute: nav.offCount >= 2 && !nav.arrived, along: nav.along, dark: navDark, destination: destLabel },
      spokenRef.current
    );
    spokenRef.current = spoken;
    if (cue && voiceOn) {
      speak(cue.text);
      buzz(cue.vibrate);
    }
  }, [nav, navDark, voiceOn, destLabel]);

  return (
    <main className="relative flex-1 min-h-dvh overflow-hidden">

      {/* 상단: 서비스 이름 / 선택 안내 */}
      <header className="pointer-events-none absolute inset-x-0 top-0 z-[1000] flex flex-col items-start gap-2 p-3 pt-[max(0.75rem,env(safe-area-inset-top))] md:flex-row md:items-center">
        <div className="pointer-events-auto inline-flex items-center gap-2 rounded-2xl border border-line bg-panel/90 px-4 py-2.5 shadow-lg backdrop-blur">
          <span aria-hidden className="h-2.5 w-2.5 rounded-full bg-accent shadow-[0_0_12px_var(--accent)]" />
          <h1 className="text-base font-bold tracking-tight">환한길</h1>
          <span className="hidden text-xs text-muted sm:inline">밤길 안심 경로</span>
          {/* 지역 고르기 (길 안내 중에는 숨김) */}
          {!nav && (
            <div role="radiogroup" aria-label="지역" className="ml-1 inline-flex rounded-xl border border-line p-0.5">
              {REGIONS.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  role="radio"
                  aria-checked={r.id === regionId}
                  onClick={() => {
                    setMessage(null);
                    setSafe(null);
                    switchRegion(r.id);
                    if (mode === "route") setPicking("from");
                  }}
                  className={`min-h-7 rounded-lg px-2.5 py-1 text-xs ${r.id === regionId ? "bg-accent font-bold text-accent-ink" : "text-muted"}`}
                >
                  {r.name}
                </button>
              ))}
            </div>
          )}
        </div>
        {!online && (
          <p role="status" className="pointer-events-auto rounded-xl border border-warn/50 bg-panel/95 px-3 py-2 text-xs text-warn shadow-lg">
            📵 인터넷이 끊겼어요 · 이미 받은 지역의 지도·경로·비상벨은 쓸 수 있어요
          </p>
        )}
        {mode === "route" && picking && (
          <p
            role="status"
            className="pointer-events-auto rounded-xl bg-accent px-3 py-2 text-sm font-bold text-accent-ink shadow-lg"
          >
            지도에서 {picking === "from" ? "출발지" : "도착지"}를 눌러 주세요
          </p>
        )}
      </header>

      {/* 패널: 휴대폰은 아래쪽, 넓은 화면은 왼쪽에 붙임 */}
      <section
        aria-label={mode === "route" ? "안심 경로 찾기" : "안전시설 보기"}
        className="absolute inset-x-0 bottom-0 z-[1000] p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:inset-x-auto md:bottom-auto md:left-0 md:top-16 md:w-[400px]"
      >
        <div data-sheet className="mx-auto max-h-[55dvh] max-w-xl overflow-y-auto rounded-3xl border border-line bg-panel/95 p-4 shadow-2xl backdrop-blur md:max-h-[calc(100dvh-5.5rem)]">
          {reporting ? (
            <ReportPanel
              pos={reporting.pos}
              picking={reporting.picking}
              locating={reporting.locating}
              onPickOnMap={() => setReporting((r) => r && { ...r, picking: true })}
              onLocate={locateForReport}
              onDone={(sent) => {
                setReporting(null);
                if (sent) {
                  setNotice("제보 고마워요! 14일 동안 지도에 보이고 안심 경로에 반영돼요.");
                  setTimeout(() => setNotice(null), 5000);
                  loadReports();
                }
              }}
            />
          ) : safe ? (
            <SafeNearby
              origin={safe.origin}
              locating={safe.locating}
              error={safe.error}
              data={data}
              onRoute={(lat, lng, name) => void routeToSafe(lat, lng, name)}
              onClose={() => setSafe(null)}
            />
          ) : mode === "browse" ? (
            <>
              {!onboarded && <Onboarding onDone={finishOnboarding} exampleHref={EXAMPLE_ROUTE} />}

              {/* 가장 먼저 할 일: 어디로 갈지 */}
              <button
                type="button"
                onClick={startWhereTo}
                className="flex w-full items-center gap-3 rounded-2xl bg-accent px-4 py-3.5 text-left text-accent-ink shadow-[0_0_24px_rgba(255,209,102,0.25)] active:scale-[0.99]"
              >
                <span aria-hidden className="text-lg">
                  🔍
                </span>
                <span className="flex-1">
                  <span className="block text-base font-bold">어디로 가세요?</span>
                  <span className="block text-xs opacity-75">지금 위치에서 밝고 안전한 길을 찾아 드려요</span>
                </span>
              </button>

              <div className="mt-2 grid grid-cols-2 gap-2">
                {home ? (
                  <button
                    type="button"
                    onClick={goHome}
                    className="rounded-2xl border border-accent py-2.5 text-sm font-bold text-accent active:scale-[0.99]"
                  >
                    🏠 {home.name}까지
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={startRouteMode}
                    className="rounded-2xl border border-line py-2.5 text-sm font-bold active:scale-[0.99]"
                  >
                    출발·도착 직접 고르기
                  </button>
                )}
                <button
                  type="button"
                  onClick={openSafe}
                  className="rounded-2xl border border-danger/60 py-2.5 text-sm font-bold text-danger active:scale-[0.99]"
                >
                  🆘 주변 · 112
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  setMessage(null);
                  setReporting({ pos: null, picking: false, locating: false });
                }}
                className="mt-1 w-full py-1.5 text-center text-xs text-muted underline underline-offset-2"
              >
                ⚠ 어두운 곳·고장 난 가로등 제보하기{reports.length ? ` · 최근 ${reports.length}건` : ""}
              </button>

              {/* 처음 온 사람(심사위원 포함)이 바로 차이를 볼 수 있는 예시: 낮·밤 모두 어두운 길 약 400m를 줄이는 경로 */}
              <a
                href={EXAMPLE_ROUTE}
                className="mt-1 flex items-center justify-center gap-1.5 rounded-xl border border-safe/40 bg-safe/10 py-2 text-xs font-bold text-safe"
              >
                👀 예시로 먼저 보기 · 전주교대 → 한옥마을
              </a>

              {/* 지도 표시: 작게 */}
              <div className="mt-3 flex items-center justify-between gap-2">
                <p className="text-[11px] text-muted">지도에 표시</p>
                <Link href="/about" className="-my-1 py-1 text-[11px] text-muted underline underline-offset-2">
                  데이터 안내
                </Link>
              </div>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {LAYERS.map((l) => {
                  const on = visible[l.id];
                  const empty = (l.id === "street" ? graph !== null : data !== null) && counts[l.id] === 0;
                  const loading = l.id === "street" ? graph === null : data === null;
                  return (
                    <button
                      key={l.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setVisible((v) => ({ ...v, [l.id]: !v[l.id] }))}
                      className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition ${
                        on ? "border-line bg-panel-2" : "border-transparent opacity-45"
                      }`}
                    >
                      <span className="h-2 w-2 rounded-full" style={{ background: l.color }} aria-hidden />
                      {l.short}
                      <span className="text-muted">
                        {loading ? "…" : empty ? "준비 중" : counts[l.id].toLocaleString()}
                      </span>
                    </button>
                  );
                })}
              </div>
            </>
          ) : nav && shownSafe && line ? (
            <NavPanel
              nav={nav}
              total={line.total}
              segment={navSegment}
              dark={navDark}
              destination={to?.label ?? "도착지"}
              onReroute={reroute}
              onFollow={() => setNav((p) => p && { ...p, follow: true })}
              onStop={() => {
                stopVoice();
                setNav(null);
              }}
              onSafe={openSafe}
              onNotify={notifyFamily}
              late={late && navWalking}
              onLateOk={lateOk}
              voiceOn={voiceOn}
              onToggleVoice={() => setVoiceOn(!voiceOn)}
            />
          ) : (
            <>
              {/* 휴대폰에서 접혔을 때: 출발 → 도착 한 줄 (누르면 펼침) */}
              {compact && (
                <div className="mb-1 flex items-center gap-2 md:hidden">
                  <button
                    type="button"
                    onClick={() => setSheetOpen(true)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 rounded-xl border border-line px-3 py-2 text-left text-sm"
                  >
                    <span className="min-w-0 truncate">{from?.label}</span>
                    <span aria-hidden className="shrink-0 text-muted">→</span>
                    <span className="min-w-0 truncate font-bold">{to?.label}</span>
                    <span aria-hidden className="ml-auto shrink-0 pl-1 text-xs text-muted">✎</span>
                  </button>
                  <button type="button" onClick={closeRouteMode} className="shrink-0 px-1 py-2 text-xs text-muted underline underline-offset-2">
                    닫기
                  </button>
                </div>
              )}
              <div className={compact ? "hidden md:block" : ""}>
              <div className="mb-3 flex items-center justify-between">
                <p className="text-sm font-bold">안심 경로 찾기</p>
                {hasResult && (
                  <button type="button" onClick={() => setSheetOpen(false)} className="-my-1 ml-auto mr-2 rounded-lg border border-line px-2 py-1 text-xs text-muted md:hidden">
                    ▾ 지도 크게
                  </button>
                )}
                <button type="button" onClick={closeRouteMode} className="-my-1 -mr-2 px-2 py-1.5 text-xs text-muted underline underline-offset-2">
                  닫기
                </button>
              </div>

              <div className="flex gap-2">
                <div className="flex-1 space-y-2">
                  {(["from", "to"] as const).map((field) => {
                    const p = field === "from" ? from : to;
                    return (
                      <PlaceField
                        key={field}
                        field={field}
                        label={p?.label ?? null}
                        active={picking === field}
                        locating={locating}
                        onFocus={() => setPicking(field)}
                        // 검색 결과 좌표는 저장하지 않고, 가장 가까운 OSM 길 위의 점으로 바꿔서 씁니다
                        onSelect={(r) => void setPoint(field, r.lat, r.lng, r.name)}
                        onLocate={() => locateMe(field)}
                        region={regionId}
                        autoFocus={field === "to" && focusTo && !to}
                      />
                    );
                  })}
                </div>
                <button
                  type="button"
                  onClick={swap}
                  aria-label="출발지와 도착지 바꾸기"
                  className="self-center rounded-xl border border-line px-2.5 py-3 text-muted"
                >
                  ⇅
                </button>
              </div>

              <MyPlaces
                places={places}
                campuses={region.places}
                target={(() => {
                  // 아직 저장되지 않은 도착지(없으면 출발지)를 저장 후보로
                  const t = to ? { field: "to" as const, ...to } : from ? { field: "from" as const, ...from } : null;
                  return t && !findNear(places, (t.orig ?? t).lat, (t.orig ?? t).lng) ? t : null;
                })()}
                onPick={(lat, lng, name) => void setPoint(picking ?? (!from ? "from" : "to"), lat, lng, name)}
                onRemove={(id) => writePlaces(removePlace(places, id))}
                onSave={savePlace}
              />

              <div className="mt-3 flex items-center justify-between gap-3">
                <span className="text-xs text-muted">안전 우선 정도</span>
                <div className="flex rounded-xl border border-line p-0.5" role="radiogroup" aria-label="안전 우선 정도">
                  {(Object.keys(LEVEL_LABEL) as Level[]).map((lv) => (
                    <button
                      key={lv}
                      type="button"
                      role="radio"
                      aria-checked={level === lv}
                      onClick={() => setLevel(lv)}
                      className={`rounded-lg px-3 py-1 text-xs ${level === lv ? "bg-accent font-bold text-accent-ink" : "text-muted"}`}
                    >
                      {LEVEL_LABEL[lv]}
                    </button>
                  ))}
                </div>
              </div>

              <NightToggle night={night} auto={nightOverride === null} onToggle={() => setNightOverride(!night)} />

              </div>

              {!graph && <p className="mt-3 text-xs text-muted">길 데이터를 불러오는 중…</p>}
              {routes?.failed && <p className="mt-3 text-sm text-danger">두 지점을 잇는 길을 찾지 못했어요.</p>}
              {routes && routes.safe && routes.short && (
                <RouteResult
                  safe={routes.safe}
                  short={routes.short}
                  same={routes.same}
                  onStart={startNav}
                  onShare={shareRoute}
                  compact={compact}
                  onExpand={() => setSheetOpen(true)}
                />
              )}
            </>
          )}

          {notice && (
            <p role="status" className="mt-3 rounded-xl bg-safe/15 px-3 py-2 text-xs text-safe">
              {notice}
            </p>
          )}
          {message && (
            <p role="alert" className="mt-3 rounded-xl bg-danger/15 px-3 py-2 text-xs text-danger">
              {message}
            </p>
          )}
          {loadError && (
            <div role="alert" className="mt-3 rounded-xl bg-danger/15 px-3 py-2.5 text-xs text-danger">
              <p>
                {loadError} {online ? "인터넷이 느리거나 잠시 문제가 있을 수 있어요." : "인터넷 연결이 끊겨 있어요. 연결되면 자동으로 다시 받아요."}
              </p>
              <button
                type="button"
                onClick={retryLoad}
                className="mt-2 w-full rounded-lg border border-danger/60 py-2 text-sm font-bold text-danger"
              >
                다시 시도
              </button>
            </div>
          )}
        </div>
      </section>
      {/* 지도는 맨 뒤에 둬서 키보드(Tab)로는 위쪽 버튼과 패널부터 가도록 (화면 순서는 z-index로 정함) */}
      <MapView
        data={data}
        graph={graph}
        region={region}
        visible={visible}
        from={mode === "route" ? from : null}
        to={mode === "route" ? to : null}
        safe={mode === "route" ? shownSafe : null}
        short={mode === "route" ? shownShort : null}
        onPick={onMapPick}
        picking={(mode === "route" && picking !== null && !nav) || !!reporting?.picking}
        reports={reports}
        mark={reporting?.pos ?? null}
        // 길 안내 중이거나 "가까운 안전한 곳"을 열었을 때 내 위치를 보여줌
        me={nav?.me ?? (safe?.origin ? { ...safe.origin, acc: 20 } : null)}
        follow={nav ? nav.follow : !!safe?.origin}
        onUserMove={() => setNav((p) => (p && p.follow ? { ...p, follow: false } : p))}
      />
    </main>
  );
}
