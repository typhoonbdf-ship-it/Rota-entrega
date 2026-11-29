import React, { useEffect, useMemo, useRef, useState } from "react";
import { MapContainer, TileLayer, Marker, Popup, Polyline, useMap } from "react-leaflet";
import L from "leaflet";

const api = async (path, options = {}) => {
  const token = localStorage.getItem("rota_token");
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(options.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {})
    }
  });
  if (response.status === 204) return null;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Erro na operação.");
  return data;
};

const icon = (color, label = "") => L.divIcon({
  className: "custom-marker",
  html: `<div style="background:${color}" class="marker-pin">${label}</div>`,
  iconSize: [34, 42],
  iconAnchor: [17, 42]
});

function FitMap({ points }) {
  const map = useMap();
  const lastBounds = useRef("");
  useEffect(() => {
    const valid = points.filter((p) => Number.isFinite(p?.latitude) && Number.isFinite(p?.longitude));
    if (!valid.length) return;
    const signature = valid.map((p) => `${p.latitude},${p.longitude}`).sort().join("|");
    if (signature === lastBounds.current) return;
    lastBounds.current = signature;
    if (valid.length === 1) map.setView([valid[0].latitude, valid[0].longitude], 15);
    else map.fitBounds(valid.map((p) => [p.latitude, p.longitude]), { padding: [45, 45] });
  }, [points, map]);
  return null;
}

function FollowGps({ position }) {
  const map = useMap();
  useEffect(() => {
    if (position) map.panTo([position.latitude, position.longitude], { animate: true, duration: 0.6 });
  }, [position?.latitude, position?.longitude, map]);
  return null;
}

function geometryToNextStop(value, delivery) {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  const coordinates = parsed?.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length < 2 || !delivery) return parsed;
  const target = [Number(delivery.longitude), Number(delivery.latitude)];
  let closestIndex = 0;
  let closestDistance = Number.POSITIVE_INFINITY;
  coordinates.forEach(([longitude, latitude], index) => {
    const distance = (longitude - target[0]) ** 2 + (latitude - target[1]) ** 2;
    if (distance < closestDistance) {
      closestDistance = distance;
      closestIndex = index;
    }
  });
  const clipped = coordinates.slice(0, closestIndex + 1);
  const last = clipped[clipped.length - 1];
  if (last[0] !== target[0] || last[1] !== target[1]) clipped.push(target);
  return { ...parsed, coordinates: clipped };
}

function mergeRouteDeliveries(current, routeDeliveries, routeId) {
  const updatedIds = new Set(routeDeliveries.map((delivery) => delivery.id));
  const preserved = current.filter((delivery) => (
    !updatedIds.has(delivery.id)
    && (delivery.route_id !== routeId || delivery.status !== "pending")
  ));
  return [...preserved, ...routeDeliveries];
}

function carIcon(heading = 0) {
  return L.divIcon({
    className: "vehicle-marker-wrap",
    html: `<div class="vehicle-marker" style="transform:rotate(${heading}deg)">🚐</div>`,
    iconSize: [42, 42],
    iconAnchor: [21, 21]
  });
}

function VehicleMarker({ position }) {
  const [displayPosition, setDisplayPosition] = useState(position);
  const [heading, setHeading] = useState(0);
  const previous = useRef(position);
  useEffect(() => {
    if (!position) return undefined;
    const from = previous.current || position;
    const to = position;
    const deltaLatitude = to.latitude - from.latitude;
    const deltaLongitude = to.longitude - from.longitude;
    if (Math.abs(deltaLatitude) + Math.abs(deltaLongitude) > 0.000001) {
      setHeading((Math.atan2(deltaLongitude, deltaLatitude) * 180) / Math.PI);
    }
    const started = performance.now();
    const duration = 850;
    let frame;
    const animate = (now) => {
      const progress = Math.min((now - started) / duration, 1);
      setDisplayPosition({
        latitude: from.latitude + deltaLatitude * progress,
        longitude: from.longitude + deltaLongitude * progress
      });
      if (progress < 1) frame = requestAnimationFrame(animate);
      else previous.current = to;
    };
    frame = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(frame);
  }, [position?.latitude, position?.longitude]);
  if (!displayPosition) return null;
  return (
    <Marker position={[displayPosition.latitude, displayPosition.longitude]} icon={carIcon(heading)}>
      <Popup>Sua posição GPS (rastreamento autorizado)</Popup>
    </Marker>
  );
}

function MiniNavigationMap({ position, destination, geometry }) {
  const line = geometry?.coordinates?.map(([longitude, latitude]) => [latitude, longitude]) || [];
  return (
    <div className="navigation-mini-map">
      <MapContainer center={[position.latitude, position.longitude]} zoom={15} scrollWheelZoom={false} dragging={false} zoomControl={false}>
        <TileLayer attribution="&copy; OpenStreetMap" url={import.meta.env.VITE_OSM_TILE_URL || "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"} />
        <FollowGps position={position} />
        {line.length > 1 && <Polyline positions={line} pathOptions={{ color: "#2563eb", weight: 5, opacity: 0.9 }} />}
        <VehicleMarker position={position} />
        <Marker position={[destination.latitude, destination.longitude]} icon={icon("#f97316", "D")}>
          <Popup>Próxima entrega</Popup>
        </Marker>
      </MapContainer>
    </div>
  );
}

function RouteChoiceDialog({ delivery, busy, onCancel, onConfirm }) {
  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [busy, onCancel]);

  if (!delivery) return null;
  return (
    <div
      className="route-choice-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <section className="route-choice-dialog" role="dialog" aria-modal="true" aria-labelledby="route-choice-title" aria-describedby="route-choice-description">
        <div className="route-choice-heading">
          <div className="route-choice-icon">↗</div>
          <button className="route-choice-close" type="button" onClick={onCancel} disabled={busy} aria-label="Fechar">×</button>
        </div>
        <p className="route-choice-eyebrow">ALTERAR PRÓXIMA PARADA</p>
        <h2 id="route-choice-title">Ir para esta entrega?</h2>
        <p className="route-choice-description" id="route-choice-description">
          A rota será recalculada para você seguir primeiro até o destino selecionado.
        </p>
        <div className="route-choice-destination">
          <span className="route-choice-order">#{delivery.position || "—"}</span>
          <div>
            <strong>{delivery.recipient}</strong>
            <span>{delivery.address || `${delivery.cep || ""} ${delivery.number || ""}`}</span>
          </div>
        </div>
        <div className="route-choice-actions">
          <button type="button" className="secondary" onClick={onCancel} disabled={busy}>Manter rota atual</button>
          <button type="button" className="primary" onClick={onConfirm} disabled={busy}>
            {busy ? "RECALCULANDO..." : "SIM, IR PARA ESSA ENTREGA"}
          </button>
        </div>
      </section>
    </div>
  );
}

function AddressPreview({ result }) {
  const approximate = result.accuracy === "approximate";
  return (
    <div className="address-preview">
      <div className="address-preview-map">
        <MapContainer
          key={`${result.latitude},${result.longitude}`}
          center={[result.latitude, result.longitude]}
          zoom={16}
          scrollWheelZoom={false}
        >
          <TileLayer attribution="&copy; OpenStreetMap" url={import.meta.env.VITE_OSM_TILE_URL || "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"} />
          <Marker position={[result.latitude, result.longitude]} icon={icon(approximate ? "#f97316" : "#16a34a", "⌖")}>
            <Popup>{result.address}</Popup>
          </Marker>
        </MapContainer>
      </div>
      <div className="address-preview-copy">
        <strong>{approximate ? "Ponto aproximado da rua" : "Endereço localizado"}</strong>
        <span>{result.address}</span>
        {approximate && <small>O número não foi encontrado no mapa. Confira o ponto aproximado antes de salvar.</small>}
      </div>
    </div>
  );
}

const emptyDelivery = {
  cep: "", number: ""
};

function AuthScreen({ onAuth }) {
  const [mode, setMode] = useState("login");
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const [error, setError] = useState("");
  const submit = async (event) => {
    event.preventDefault();
    setError("");
    try {
      const data = await api(`/api/auth/${mode}`, {
        method: "POST",
        body: JSON.stringify(form)
      });
      localStorage.setItem("rota_token", data.token);
      onAuth(data.user);
    } catch (err) {
      setError(err.message);
    }
  };
  return (
    <main className="auth-shell">
      <section className="auth-brand">
        <div className="brand-mark">RI</div>
        <h1>Rota Inteligente</h1>
        <p>Planejamento profissional de entregas pelas ruas reais.</p>
      </section>
      <form className="auth-card" onSubmit={submit}>
        <h2>{mode === "login" ? "Acesse sua conta" : "Criar conta"}</h2>
        {mode === "register" && (
          <label>Nome<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></label>
        )}
        <label>E-mail<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></label>
        <label>Senha<input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required /></label>
        {error && <div className="alert error">{error}</div>}
        <button className="primary full" type="submit">{mode === "login" ? "ENTRAR" : "CRIAR CONTA"}</button>
        <button type="button" className="link-button" onClick={() => setMode(mode === "login" ? "register" : "login")}>
          {mode === "login" ? "Criar uma conta" : "Já tenho conta"}
        </button>
      </form>
    </main>
  );
}

function App() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [theme, setTheme] = useState(localStorage.getItem("rota_theme") || "light");
  const [activePage, setActivePage] = useState("rota");
  const [deliveries, setDeliveries] = useState([]);
  const [start, setStart] = useState(null);
  const [routeOrigin, setRouteOrigin] = useState(null);
  const [route, setRoute] = useState(null);
  const [geometry, setGeometry] = useState(null);
  const [toast, setToast] = useState("");
  const [gps, setGps] = useState(null);
  const [watching, setWatching] = useState(false);
  const watchId = useRef(null);
  const lastGpsRecalculation = useRef(null);
  const recalculationInProgress = useRef(false);
  const preferredDelivery = useRef({ routeId: null, deliveryId: null });

  const [startForm, setStartForm] = useState({ cep: "", number: "" });
  const [startResults, setStartResults] = useState([]);
  const [deliveryForm, setDeliveryForm] = useState(emptyDelivery);
  const [deliveryOpen, setDeliveryOpen] = useState(false);
  const [deliveryResults, setDeliveryResults] = useState([]);
  const [deliveryPreview, setDeliveryPreview] = useState(null);
  const [routeSetupOpen, setRouteSetupOpen] = useState(false);
  const [routeStartMode, setRouteStartMode] = useState("saved");
  const [routeStartForm, setRouteStartForm] = useState({ cep: "", number: "" });
  const [routeStartResults, setRouteStartResults] = useState([]);
  const [routeStartPreview, setRouteStartPreview] = useState(null);
  const [routeGenerating, setRouteGenerating] = useState(false);
  const [deliveryRouteChoice, setDeliveryRouteChoice] = useState(null);
  const [changingRouteTarget, setChangingRouteTarget] = useState(false);
  const [navigationActive, setNavigationActive] = useState(false);
  const [navigationStarting, setNavigationStarting] = useState(false);
  const [guidance, setGuidance] = useState(null);
  const [recalculating, setRecalculating] = useState(false);
  const [statusUpdatingId, setStatusUpdatingId] = useState(null);
  const [gpsUpdatedAt, setGpsUpdatedAt] = useState(null);
  const navigationPoll = useRef(null);
  const navigationPollInProgress = useRef(false);
  const navigationStartInProgress = useRef(false);
  const navigationSession = useRef(0);
  const arrivalNotifiedStop = useRef(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("rota_theme", theme);
  }, [theme]);

  useEffect(() => {
    api("/api/me").then(({ user }) => setUser(user)).catch(() => localStorage.removeItem("rota_token")).finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!user) return;
    Promise.all([api("/api/deliveries"), api("/api/start"), api("/api/routes")]).then(([d, s, routes]) => {
      setDeliveries(d);
      setStart(s);
      setRouteOrigin(s);
      if (s) setStartForm({ cep: s.cep || "", number: s.number || "" });
      const currentRoute = routes.find((item) => item.status === "active")
        || routes.find((item) => item.status === "planned" && d.some((delivery) => delivery.route_id === item.id && delivery.status === "pending"));
      if (currentRoute) {
        setRoute(currentRoute);
        const storedPreferredId = localStorage.getItem(`rota_preferred_delivery_${currentRoute.id}`);
        const storedPreferenceIsPending = d.some((delivery) =>
          String(delivery.id) === storedPreferredId
          && delivery.route_id === currentRoute.id
          && delivery.status === "pending"
        );
        if (storedPreferenceIsPending) {
          preferredDelivery.current = { routeId: currentRoute.id, deliveryId: storedPreferredId };
        } else {
          localStorage.removeItem(`rota_preferred_delivery_${currentRoute.id}`);
          preferredDelivery.current = { routeId: null, deliveryId: null };
        }
        const pendingForRoute = d
          .filter((delivery) => delivery.route_id === currentRoute.id && delivery.status === "pending")
          .sort((first, second) => (first.position || 999) - (second.position || 999));
        const storedGeometry = typeof currentRoute.geometry === "string" ? JSON.parse(currentRoute.geometry) : currentRoute.geometry;
        const savedOrigin = storedGeometry?.origin;
        setRouteOrigin(savedOrigin || s);
        setGeometry(geometryToNextStop(storedGeometry, pendingForRoute[0]));
      }
    }).catch((err) => notify(err.message));
  }, [user]);

  useEffect(() => () => {
    if (watchId.current !== null && navigator.geolocation) navigator.geolocation.clearWatch(watchId.current);
    if (navigationPoll.current !== null) window.clearInterval(navigationPoll.current);
  }, []);

  const notify = (message) => {
    setToast(message);
    setTimeout(() => setToast(""), 4000);
  };

  const routeRecalculationBody = (origin, routeId, preferredDeliveryId = null) => {
    const preference = preferredDelivery.current;
    const deliveryId = preferredDeliveryId
      || (String(preference.routeId) === String(routeId)
      ? preference.deliveryId
      : localStorage.getItem(`rota_preferred_delivery_${routeId}`));
    return {
      ...(origin || {}),
      ...(deliveryId ? { deliveryId } : {})
    };
  };

  const clearPreferredDelivery = (routeId, deliveryId) => {
    const preference = preferredDelivery.current;
    if (String(preference.routeId) === String(routeId) && String(preference.deliveryId) === String(deliveryId)) {
      preferredDelivery.current = { routeId: null, deliveryId: null };
    }
    const storageKey = `rota_preferred_delivery_${routeId}`;
    if (localStorage.getItem(storageKey) === String(deliveryId)) localStorage.removeItem(storageKey);
  };

  const geocode = async (address, destination = "start") => {
    try {
      const data = await api("/api/geocode", { method: "POST", body: JSON.stringify(address) });
      if (!data.results.length) throw new Error("Não localizei o endereço. Confira o CEP e o número.");
      if (destination === "start") setStartResults(data.results);
      else setDeliveryResults(data.results);
      return data.results;
    } catch (err) {
      notify(err.message);
      return [];
    }
  };

  const locateStart = async () => {
    const results = await geocode(startForm, "start");
    if (results.length === 1 || results[0]?.accuracy === "approximate") {
      await saveStart(results[0]);
      if (results[0]?.accuracy === "approximate") notify("Número não localizado no mapa. Marcamos automaticamente o ponto disponível mais próximo da rua.");
    }
  };

  const saveStart = async (result) => {
    try {
      const saved = await api("/api/start", {
        method: "POST",
        body: JSON.stringify({ address: result.address, cep: startForm.cep, number: startForm.number, latitude: result.latitude, longitude: result.longitude })
      });
      setStart(saved);
      setStartResults([]);
      notify("Local de partida confirmado.");
    } catch (err) {
      notify(err.message);
    }
  };

  const useGpsStart = () => {
    if (!navigator.geolocation) return notify("Geolocalização não suportada neste dispositivo.");
    navigator.geolocation.getCurrentPosition(async (position) => {
      try {
        const { latitude, longitude } = position.coords;
        const data = await api("/api/reverse-geocode", { method: "POST", body: JSON.stringify({ latitude, longitude }) });
        const result = data.result;
        await saveStart({ address: result.display_name, latitude, longitude });
      } catch (err) {
        notify(err.message);
      }
    }, () => notify("Não foi possível obter sua localização. Verifique as permissões."));
  };

  const locateDelivery = async () => {
    const results = await geocode(deliveryForm, "delivery");
    if (results.length === 1 || results[0]?.accuracy === "approximate") setDeliveryPreview(results[0]);
  };

  const addDelivery = async (result) => {
    try {
      const data = await api("/api/deliveries", {
        method: "POST",
        body: JSON.stringify({
          ...deliveryForm,
          address: result.address,
          latitude: result.latitude,
          longitude: result.longitude
        })
      });
      setDeliveries((current) => [...current, data]);
      setDeliveryForm(emptyDelivery);
      setDeliveryResults([]);
      setDeliveryPreview(null);
      setDeliveryOpen(false);
      notify("Entrega cadastrada.");
    } catch (err) {
      notify(err.message);
    }
  };

  const removeDelivery = async (id) => {
    await api(`/api/deliveries/${id}`, { method: "DELETE" });
    if (route?.id) clearPreferredDelivery(route.id, id);
    setDeliveries((current) => current.filter((d) => d.id !== id));
  };

  const updateDeliveryStatus = async (delivery, status) => {
    setStatusUpdatingId(delivery.id);
    try {
      const updated = await api(`/api/deliveries/${delivery.id}`, {
        method: "PUT",
        body: JSON.stringify({ status })
      });
      setDeliveries((current) => current.map((item) => item.id === delivery.id ? updated : item));
      if (route?.id && delivery.route_id === route.id) {
        if (status !== "pending") clearPreferredDelivery(route.id, delivery.id);
        const remaining = deliveries.some((item) => item.id !== delivery.id && item.route_id === route.id && item.status === "pending")
          || status === "pending";
        if (remaining) {
          await api(`/api/routes/${route.id}/status`, {
            method: "POST",
            body: JSON.stringify({ status: "active" })
          });
          const recalc = await api(`/api/routes/${route.id}/recalculate`, {
            method: "POST",
            body: JSON.stringify(routeRecalculationBody(gps || routeOrigin || start || {}, route.id))
          });
          setRoute(recalc.route);
          setDeliveries((current) => mergeRouteDeliveries(current, recalc.deliveries, route.id));
          setGeometry(recalc.geometry);
          setGuidance(recalc.guidance || null);
        } else {
          setGeometry(null);
          setGuidance(null);
          await api(`/api/routes/${route.id}/status`, {
            method: "POST",
            body: JSON.stringify({ status: "completed" })
          });
        }
      }
      notify("Status da entrega atualizado.");
    } catch (error) {
      notify(`Não foi possível atualizar o status: ${error.message}`);
    } finally {
      setStatusUpdatingId(null);
    }
  };

  const chooseDeliveryFromMap = async (delivery) => {
    if (!route?.id || delivery.route_id !== route.id || delivery.status !== "pending" || delivery.id === next?.id) return;
    setDeliveryRouteChoice(delivery);
  };

  const confirmDeliveryRouteChoice = async () => {
    const delivery = deliveryRouteChoice;
    if (!delivery || !route?.id) return;
    const stopNumber = delivery.position || "—";
    setChangingRouteTarget(true);
    setRecalculating(true);
    try {
      const data = await api(`/api/routes/${route.id}/recalculate`, {
        method: "POST",
        body: JSON.stringify({ ...(gps || routeOrigin || start || {}), deliveryId: delivery.id })
      });
      preferredDelivery.current = { routeId: route.id, deliveryId: String(delivery.id) };
      localStorage.setItem(`rota_preferred_delivery_${route.id}`, String(delivery.id));
      setRoute(data.route);
      setDeliveries((current) => mergeRouteDeliveries(current, data.deliveries, data.route.id));
      setGeometry(data.geometry);
      setGuidance(data.guidance || null);
      arrivalNotifiedStop.current = null;
      setDeliveryRouteChoice(null);
      notify(`Rota atualizada: Entrega #${data.deliveries[0]?.position || stopNumber} será a próxima parada.`);
    } catch (error) {
      notify(`Não foi possível recalcular até essa entrega: ${error.message}`);
    } finally {
      setChangingRouteTarget(false);
      setRecalculating(false);
    }
  };

  const importDeliveries = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      let matrix;
      if (file.name.toLowerCase().endsWith(".csv")) {
        matrix = parseCsv(await file.text());
      } else {
        const { default: readXlsxFile } = await import("read-excel-file/browser");
        matrix = await readXlsxFile(file);
      }
      const headers = (matrix[0] || []).map((value) => String(value || "")
        .normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase());
      const rows = matrix.slice(1).map((cells, index) => {
        const normalized = Object.fromEntries(headers.map((header, column) => [header, cells[column]]));
        const cepDigits = String(normalized.cep || "").replace(/\D/g, "");
        return {
          recipient: String(normalized.destinatario || normalized.nome || normalized.recipient || `Entrega ${index + 1}`),
          cep: cepDigits ? cepDigits.padStart(8, "0") : "",
          number: String(normalized.numero || normalized.number || "").trim()
        };
      }).filter((row) => row.cep.length === 8 && row.number);
      if (!rows.length) throw new Error("Planilha sem linhas válidas. Use as colunas CEP e Número.");
      if (rows.length > 100) throw new Error("Importe até 100 entregas por arquivo.");
      let geocoded = 0;
      let skipped = 0;
      for (let index = 0; index < rows.length; index++) {
        notify(`Importando endereços: ${index + 1}/${rows.length}`);
        try {
          const found = await api("/api/geocode", { method: "POST", body: JSON.stringify(rows[index]) });
          const point = found.results[0];
          if (!point) {
            skipped++;
            continue;
          }
          await api("/api/deliveries", {
            method: "POST",
            body: JSON.stringify({ ...rows[index], recipient: rows[index].recipient, address: point.address, latitude: point.latitude, longitude: point.longitude })
          });
          geocoded++;
        } catch {
          skipped++;
        }
        if (index < rows.length - 1) await new Promise((resolve) => setTimeout(resolve, 1100));
      }
      const deliveriesData = await api("/api/deliveries");
      setDeliveries(deliveriesData);
      setDeliveryOpen(false);
      notify(`${geocoded} entrega(s) importada(s); ${skipped} não localizada(s).`);
    } catch (err) {
      notify(err.message);
    } finally {
      event.target.value = "";
    }
  };

  const generateRoute = () => {
    if (!deliveries.some((d) => d.status === "pending")) return notify("Cadastre ao menos uma entrega pendente.");
    setRouteStartMode(start ? "saved" : gps ? "gps" : "other");
    setRouteStartForm({ cep: "", number: "" });
    setRouteStartResults([]);
    setRouteStartPreview(null);
    setRouteSetupOpen(true);
  };

  const locateRouteStart = async () => {
    try {
      const data = await api("/api/geocode", { method: "POST", body: JSON.stringify(routeStartForm) });
      if (!data.results.length) throw new Error("Não localizei o CEP. Confira o CEP e o número.");
      setRouteStartResults(data.results);
      setRouteStartPreview(data.results.length === 1 || data.results[0]?.accuracy === "approximate" ? data.results[0] : null);
    } catch (error) {
      notify(error.message);
    }
  };

  const createRoute = async () => {
    const origin = routeStartMode === "other"
      ? routeStartPreview
      : routeStartMode === "gps"
        ? gps && { ...gps, address: "Localização atual", cep: "", number: "" }
        : null;
    if (routeStartMode === "other" && !origin) return notify("Localize e confirme o CEP do ponto de partida.");
    if (routeStartMode === "gps" && !origin) return notify("Ative o GPS e permita o acesso à sua localização.");
    if (routeStartMode === "saved" && !start) return notify("Cadastre um local de partida ou escolha outro CEP.");
    setRouteGenerating(true);
    try {
      const data = await api("/api/routes/generate", {
        method: "POST",
        body: JSON.stringify({
          name: `Rota ${new Date().toLocaleDateString("pt-BR")}`,
          ...(origin
            ? { origin: { ...origin, ...routeStartForm } }
            : { startId: start.id })
        })
      });
      setRoute(data.route);
      preferredDelivery.current = { routeId: null, deliveryId: null };
      setDeliveries((current) => mergeRouteDeliveries(current, data.deliveries, data.route.id));
      setGeometry(data.geometry);
      setRouteOrigin(origin || start);
      setGuidance(data.guidance || null);
      await api(`/api/routes/${data.route.id}/status`, { method: "POST", body: JSON.stringify({ status: "active" }) });
      setRouteSetupOpen(false);
      notify("Rota otimizada pela malha viária.");
      setActivePage("rota");
    } catch (err) {
      notify(err.message);
    } finally {
      setRouteGenerating(false);
    }
  };

  const completeDelivery = async (status = "completed", reason = "") => {
    const next = orderedDeliveries.find((d) => d.status === "pending");
    if (!next || !route) return;
    try {
      await api(`/api/routes/${route.id}/complete/${next.id}`, {
        method: "POST",
        body: JSON.stringify({ status, reason })
      });
      clearPreferredDelivery(route.id, next.id);
      setDeliveries((current) => current.map((d) => d.id === next.id
        ? { ...d, status, completed_at: status === "completed" ? new Date().toISOString() : null }
        : d));
      const recalc = await api(`/api/routes/${route.id}/recalculate`, {
        method: "POST",
        body: JSON.stringify(routeRecalculationBody(gps || { latitude: next.latitude, longitude: next.longitude }, route.id))
      });
      setDeliveries((current) => mergeRouteDeliveries(current, recalc.deliveries, route.id));
      setGeometry(recalc.geometry);
      setRoute(recalc.route);
      setGuidance(recalc.guidance || null);
      if (!recalc.deliveries.some((d) => d.status === "pending")) {
        await api(`/api/routes/${route.id}/status`, { method: "POST", body: JSON.stringify({ status: "completed" }) });
        stopNavigation();
      }
      notify(status === "completed" ? "Entrega concluída. Próxima parada atualizada." : "Entrega marcada como não realizada.");
    } catch (err) {
      notify(err.message);
    }
  };

  const exportReport = async (routeId) => {
    try {
      const response = await fetch(`/api/report/${routeId}`, {
        headers: { Authorization: `Bearer ${localStorage.getItem("rota_token")}` }
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "Não foi possível exportar o relatório.");
      }
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = `rota-${routeId}.csv`;
      link.click();
      URL.revokeObjectURL(objectUrl);
    } catch (error) {
      notify(error.message);
    }
  };

  const refreshRoute = async (origin = gps || routeOrigin || start, showSuccess = false, preferredDeliveryId = null) => {
    if (!route?.id) {
      notify("Gere uma rota antes de reavaliar o caminho.");
      return null;
    }
    if (!origin) {
      notify("Configure o ponto de partida ou permita o acesso à localização.");
      return null;
    }
    setRecalculating(true);
    try {
      const data = await api(`/api/routes/${route.id}/recalculate`, {
        method: "POST",
        body: JSON.stringify(routeRecalculationBody(origin, route.id, preferredDeliveryId))
      });
      if (preferredDeliveryId) {
        preferredDelivery.current = { routeId: route.id, deliveryId: String(preferredDeliveryId) };
        localStorage.setItem(`rota_preferred_delivery_${route.id}`, String(preferredDeliveryId));
      }
      setRoute(data.route);
      setDeliveries((current) => mergeRouteDeliveries(current, data.deliveries, route.id));
      setGeometry(data.geometry);
      setGuidance(data.guidance || null);
      if (showSuccess) notify("Rota reavaliada pela duração estimada nas vias.");
      return data;
    } catch (error) {
      notify(`Não foi possível reavaliar a rota: ${error.message}`);
      return null;
    } finally {
      setRecalculating(false);
    }
  };

  const stopNavigation = () => {
    navigationSession.current += 1;
    if (navigationPoll.current !== null) window.clearInterval(navigationPoll.current);
    navigationPoll.current = null;
    navigationPollInProgress.current = false;
    setNavigationActive(false);
  };

  const logout = () => {
    stopNavigation();
    if (watchId.current !== null && navigator.geolocation) navigator.geolocation.clearWatch(watchId.current);
    watchId.current = null;
    setWatching(false);
    setGps(null);
    localStorage.removeItem("rota_token");
    setUser(null);
  };

  const getCurrentPosition = () => new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Este dispositivo não oferece geolocalização."));
      return;
    }
    navigator.geolocation.getCurrentPosition(resolve, () => reject(new Error("Permita o acesso à localização para iniciar a navegação.")), {
      enableHighAccuracy: true,
      maximumAge: 0,
      timeout: 20000
    });
  });

  const navigate = async () => {
    if (navigationActive || navigationStartInProgress.current) return;
    if (!next || !route) return notify("Gere uma rota antes de iniciar a navegação.");
    navigationStartInProgress.current = true;
    setNavigationStarting(true);
    const sessionId = ++navigationSession.current;
    try {
      const position = await getCurrentPosition();
      if (navigationSession.current !== sessionId) return;
      const origin = { latitude: position.coords.latitude, longitude: position.coords.longitude };
      setGps(origin);
      setGpsUpdatedAt(new Date());
      const data = await refreshRoute(origin, false, next.id);
      if (!data || navigationSession.current !== sessionId) return;
      setNavigationActive(true);

      const routeId = route.id;
      navigationPoll.current = window.setInterval(async () => {
        if (navigationPollInProgress.current || navigationSession.current !== sessionId) return;
        navigationPollInProgress.current = true;
        setRecalculating(true);
        try {
          const currentPosition = await getCurrentPosition();
          if (navigationSession.current !== sessionId) return;
          const current = {
            latitude: currentPosition.coords.latitude,
            longitude: currentPosition.coords.longitude
          };
          setGps(current);
          setGpsUpdatedAt(new Date());
          const updated = await api(`/api/routes/${routeId}/recalculate`, {
            method: "POST",
            body: JSON.stringify(routeRecalculationBody(current, routeId))
          });
          if (navigationSession.current !== sessionId) return;
          setRoute(updated.route);
          setDeliveries((current) => mergeRouteDeliveries(current, updated.deliveries, routeId));
          setGeometry(updated.geometry);
          setGuidance(updated.guidance || null);
        } catch (error) {
          notify(`Não foi possível atualizar o GPS e a rota: ${error.message}`);
        } finally {
          setRecalculating(false);
          navigationPollInProgress.current = false;
        }
      }, 30000);
      notify("Navegação iniciada. A posição e a rota serão atualizadas a cada 30 segundos.");
    } catch (error) {
      notify(error.message);
    } finally {
      navigationStartInProgress.current = false;
      setNavigationStarting(false);
    }
  };

  const toggleGps = () => {
    if (watching) {
      if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
      watchId.current = null;
      setWatching(false);
      return;
    }
    if (!navigator.geolocation) return notify("Geolocalização não suportada.");
    watchId.current = navigator.geolocation.watchPosition(async (position) => {
      const current = { latitude: position.coords.latitude, longitude: position.coords.longitude };
      setGps(current);
      const previous = lastGpsRecalculation.current;
      const distanceFromPrevious = previous
        ? L.latLng(previous.latitude, previous.longitude).distanceTo([current.latitude, current.longitude])
        : Number.POSITIVE_INFINITY;
      const elapsed = previous ? Date.now() - previous.timestamp : Number.POSITIVE_INFINITY;
      if (!navigationActive && route?.id && !recalculationInProgress.current && (distanceFromPrevious >= 200 || elapsed >= 60000)) {
        lastGpsRecalculation.current = { ...current, timestamp: Date.now() };
        recalculationInProgress.current = true;
        try {
          const data = await api(`/api/routes/${route.id}/recalculate`, {
            method: "POST",
            body: JSON.stringify(routeRecalculationBody(current, route.id))
          });
          setRoute(data.route);
          setDeliveries((current) => mergeRouteDeliveries(current, data.deliveries, route.id));
          setGeometry(data.geometry);
          setGuidance(data.guidance || null);
        } catch (error) {
          notify(`GPS atualizado; a rota não pôde ser recalculada: ${error.message}`);
        } finally {
          recalculationInProgress.current = false;
        }
      }
    }, () => notify("Não foi possível acompanhar sua localização."), { enableHighAccuracy: true, maximumAge: 10000 });
    setWatching(true);
  };

  const orderedDeliveries = useMemo(() => [...deliveries].sort((a, b) => {
    const aInCurrentRoute = route?.id && a.route_id === route.id;
    const bInCurrentRoute = route?.id && b.route_id === route.id;
    if (aInCurrentRoute !== bInCurrentRoute) return aInCurrentRoute ? -1 : 1;
    if (aInCurrentRoute && a.status !== b.status) {
      if (a.status === "pending") return -1;
      if (b.status === "pending") return 1;
    }
    const positionDifference = (a.position || Number.MAX_SAFE_INTEGER) - (b.position || Number.MAX_SAFE_INTEGER);
    return positionDifference || a.id - b.id;
  }), [deliveries, route?.id]);
  const pending = deliveries.filter((d) => d.status === "pending");
  const completed = deliveries.filter((d) => d.status === "completed");
  const next = orderedDeliveries.find((d) => d.status === "pending");
  const progress = deliveries.length ? Math.round((completed.length / deliveries.length) * 100) : 0;
  useEffect(() => {
    if (!navigationActive || !gps || !next) return;
    if (arrivalNotifiedStop.current !== next.id) arrivalNotifiedStop.current = null;
    const distance = L.latLng(gps.latitude, gps.longitude)
      .distanceTo([next.latitude, next.longitude]);
    if (distance <= 60 && arrivalNotifiedStop.current !== next.id) {
      arrivalNotifiedStop.current = next.id;
      notify(`Você chegou próximo ao destino de ${next.recipient}. Confirme a entrega quando concluir.`);
    }
  }, [gps?.latitude, gps?.longitude, next?.id, navigationActive]);
  const routeDistance = route?.distance_meters ? route.distance_meters / 1000 : 0;
  const routeDuration = route?.duration_seconds ? Math.ceil(route.duration_seconds / 60) : 0;
  const mapPoints = [
    routeOrigin || start ? { latitude: (routeOrigin || start).latitude, longitude: (routeOrigin || start).longitude } : null,
    ...deliveries.filter((d) => d.latitude && d.longitude).map((d) => ({ latitude: d.latitude, longitude: d.longitude }))
  ].filter(Boolean);
  const polyline = geometry?.coordinates?.map(([lng, lat]) => [lat, lng]) || [];
  const routeMapPoints = route && next
    ? [
      gps && navigationActive ? gps : (routeOrigin || start),
      { latitude: next.latitude, longitude: next.longitude }
    ].filter(Boolean)
    : mapPoints;
  const mapOrigin = gps || mapPoints[0];

  if (loading) return <div className="loading">Carregando Rota Inteligente…</div>;
  if (!user) return <AuthScreen onAuth={setUser} />;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="logo"><div className="brand-mark">RI</div><span>Rota Inteligente</span></div>
        <nav>
          <button className={activePage === "rota" ? "active" : ""} onClick={() => setActivePage("rota")}><span>⌖</span>Rota atual</button>
          <button className={activePage === "entregas" ? "active" : ""} onClick={() => setActivePage("entregas")}><span>▦</span>Entregas</button>
          <button className={activePage === "historico" ? "active" : ""} onClick={() => setActivePage("historico")}><span>◷</span>Histórico</button>
        </nav>
        <div className="sidebar-bottom">
          <button onClick={() => setTheme(theme === "light" ? "dark" : "light")}>{theme === "light" ? "☾" : "☀"} Tema</button>
          <button onClick={logout}>↪ Sair</button>
        </div>
      </aside>

      <main className="main">
        {activePage === "rota" && (
          <>
            <header className="topbar">
              <div><p className="eyebrow">Painel do motorista</p><h1>Boa entrega, {user.name.split(" ")[0]}!</h1></div>
              <div className="top-actions">
                <button className={`gps-button ${watching ? "active" : ""}`} onClick={toggleGps}>{watching ? "■" : "◎"} {watching ? "Pausar GPS" : "Ativar GPS"}</button>
                <button className="primary" onClick={generateRoute}>⚡ GERAR ROTA</button>
              </div>
            </header>

            {routeSetupOpen && (
              <section className="start-card route-setup">
                <div className="section-title">
                  <div><p>Planejamento</p><h2>De onde deseja começar esta rota?</h2></div>
                  <button className="icon-button" onClick={() => setRouteSetupOpen(false)}>×</button>
                </div>
                <div className="route-start-options">
                  <label className={!start ? "disabled-option" : ""}>
                    <input type="radio" name="route-start-mode" checked={routeStartMode === "saved"} disabled={!start} onChange={() => { setRouteStartMode("saved"); setRouteStartPreview(null); }} />
                    <span><strong>Usar meu ponto de partida cadastrado</strong><small>{start ? `${start.address} · a primeira entrega será escolhida pelo menor tempo de viagem a partir daqui.` : "Cadastre um ponto de partida primeiro."}</small></span>
                  </label>
                  {gps && (
                    <label>
                      <input type="radio" name="route-start-mode" checked={routeStartMode === "gps"} onChange={() => { setRouteStartMode("gps"); setRouteStartPreview(null); }} />
                      <span><strong>Usar minha localização atual</strong><small>A primeira entrega será escolhida pelo menor tempo de viagem a partir da posição GPS autorizada.</small></span>
                    </label>
                  )}
                  <label>
                    <input type="radio" name="route-start-mode" checked={routeStartMode === "other"} onChange={() => { setRouteStartMode("other"); setRouteStartPreview(null); }} />
                    <span><strong>Usar outro CEP como ponto de partida</strong><small>Informe o CEP e o número; a primeira entrega será calculada a partir desse local.</small></span>
                  </label>
                </div>
                {routeStartMode === "other" && (
                  <>
                    <div className="route-start-fields">
                      <label>CEP<input value={routeStartForm.cep} onChange={(event) => { setRouteStartForm({ ...routeStartForm, cep: event.target.value.replace(/\D/g, "").slice(0, 8) }); setRouteStartPreview(null); setRouteStartResults([]); }} placeholder="00000-000" inputMode="numeric" /></label>
                      <label>Número<input value={routeStartForm.number} onChange={(event) => { setRouteStartForm({ ...routeStartForm, number: event.target.value }); setRouteStartPreview(null); setRouteStartResults([]); }} placeholder="123" inputMode="numeric" /></label>
                      <button className="secondary" onClick={locateRouteStart}>⌖ LOCALIZAR CEP</button>
                    </div>
                    {routeStartResults.length > 1 && routeStartResults[0]?.accuracy !== "approximate" && (
                      <CandidateList results={routeStartResults} onSelect={setRouteStartPreview} />
                    )}
                    {routeStartPreview && <AddressPreview result={routeStartPreview} />}
                  </>
                )}
                <div className="preview-actions">
                  <button className="primary" onClick={createRoute} disabled={routeGenerating || (routeStartMode === "other" && !routeStartPreview)}>
                    {routeGenerating ? "CALCULANDO ROTA..." : "⚡ CALCULAR PRIMEIRA ROTA"}
                  </button>
                  <button className="secondary" onClick={() => setRouteSetupOpen(false)}>Cancelar</button>
                </div>
              </section>
            )}

            <section className="stats">
              <Stat label="Total" value={deliveries.length} icon="▦" />
              <Stat label="Concluídas" value={completed.length} icon="✓" tone="green" />
              <Stat label="Pendentes" value={pending.length} icon="◷" tone="orange" />
              <Stat label="Distância" value={routeDistance ? `${routeDistance.toFixed(1)} km` : "—"} icon="↗" />
              <Stat label="Tempo restante" value={routeDuration ? `${routeDuration} min` : "—"} icon="◷" />
              <Stat label="Progresso" value={`${progress}%`} icon="%" tone="purple" />
            </section>

            <section className="workspace">
              <div className="map-card">
                {mapOrigin ? (
                  <MapContainer center={[mapOrigin.latitude, mapOrigin.longitude]} zoom={14} scrollWheelZoom={true}>
                    <TileLayer attribution="&copy; OpenStreetMap" url={import.meta.env.VITE_OSM_TILE_URL || "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"} />
                    {(routeOrigin || start) && !(navigationActive && gps) && <Marker position={[(routeOrigin || start).latitude, (routeOrigin || start).longitude]} icon={icon("#2563eb", "P")}><Popup>Ponto de partida desta rota</Popup></Marker>}
                    {gps && (watching || navigationActive) && <VehicleMarker position={gps} />}
                    {gps && (watching || navigationActive) && <FollowGps position={gps} />}
                    {orderedDeliveries.map((d, i) => d.latitude && d.longitude ? (
                      <Marker
                        key={d.id}
                        position={[d.latitude, d.longitude]}
                        icon={icon(d.status === "completed" ? "#16a34a" : d.id === next?.id ? "#f97316" : "#64748b", d.status === "completed" ? "✓" : String(d.route_id === route?.id && d.position ? d.position : i + 1))}
                        eventHandlers={{ click: () => chooseDeliveryFromMap(d) }}
                      >
                        <Popup><strong>Entrega #{d.route_id === route?.id && d.position ? d.position : i + 1}: {d.recipient}</strong><br />{d.address}{d.status === "pending" && d.route_id === route?.id && d.id !== next?.id && <><br /><small>Clique no marcador para escolher esta entrega como próxima parada.</small></>}</Popup>
                      </Marker>
                    ) : null)}
                    {polyline.length > 1 && <Polyline positions={polyline} pathOptions={{ color: "#2563eb", weight: 5, opacity: 0.85 }} />}
                    <FitMap points={routeMapPoints} />
                  </MapContainer>
                ) : <div className="map-empty"><span>⌖</span><strong>Seu mapa aparece aqui</strong><small>Informe o CEP e o número do ponto de partida ou de uma entrega.</small></div>}
                {polyline.length > 1 && <div className="map-disclaimer">Tempo estimado pelas vias; sem dados de trânsito ou obras ao vivo.</div>}
              </div>

              <aside className="route-panel">
                <div className="progress-head"><div><span>Progresso da rota</span><strong>{progress}%</strong></div><div className="progress-track"><div style={{ width: `${progress}%` }} /></div></div>
                {next ? (
                  <div className="next-stop">
                    <div className="next-label"><span>PRÓXIMA ENTREGA</span><b>#{next.position || 1}</b></div>
                    <h2>Entrega #{next.position || 1}</h2>
                    <p className="recipient-name">{next.recipient}</p>
                    <p className="address">⌖ {next.address || `${next.cep}, ${next.number}`}</p>
                    {next.notes && <p className="notes">“{next.notes}”</p>}
                    {navigationActive && (
                      <div className="guidance-card">
                        {gps && (
                          <>
                            <span>VAN ATUALIZADA PELO GPS</span>
                            <MiniNavigationMap position={gps} destination={next} geometry={guidance?.geometry || geometry} />
                            <small>{gpsUpdatedAt ? `Última atualização ${gpsUpdatedAt.toLocaleTimeString("pt-BR")}` : "Aguardando GPS"}</small>
                          </>
                        )}
                        <span>PRÓXIMA MANOBRA</span>
                        <strong>{guidance?.instruction || "Siga o percurso destacado no mapa."}</strong>
                        {guidance && <small>{guidance.stepDistanceMeters >= 1000 ? `${(guidance.stepDistanceMeters / 1000).toFixed(1)} km` : `${guidance.stepDistanceMeters} m`} até {guidance.hasUpcomingManeuver ? "a manobra" : "a entrega"}</small>}
                        {guidance && <p>Até a entrega: {(guidance.distanceMeters / 1000).toFixed(1)} km · {Math.ceil(guidance.durationSeconds / 60)} min estimados</p>}
                      </div>
                    )}
                    <div className="stop-actions">
                      <button className="navigate" onClick={navigate} disabled={recalculating || navigationActive || navigationStarting}>
                        {navigationActive ? "✓ NAVEGAÇÃO ATIVA NO MAPA" : navigationStarting ? "AGUARDANDO AUTORIZAÇÃO DO GPS..." : "↗ INICIAR NAVEGAÇÃO ATÉ O DESTINO"}
                      </button>
                      <button className="secondary" onClick={() => refreshRoute(gps || routeOrigin || start, true)} disabled={recalculating}>
                        {recalculating ? "REAVALIANDO..." : "⟳ REAVALIAR ROTA"}
                      </button>
                      {navigationActive && <button className="secondary" onClick={stopNavigation}>■ FINALIZAR NAVEGAÇÃO</button>}
                      <button className="complete" onClick={() => completeDelivery("completed")}>✓ ENTREGA CONCLUÍDA</button>
                      <div className="failure-actions">
                        <button onClick={() => completeDelivery("failed", "Destinatário ausente")}>Destinatário ausente</button>
                        <button onClick={() => completeDelivery("failed", "Endereço não localizado")}>Endereço não localizado</button>
                        <button onClick={() => completeDelivery("postponed", "Adiada pelo motorista")}>Adiar entrega</button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="empty-next">
                    <div className="empty-icon">✓</div>
                    <h2>{deliveries.length ? "Rota concluída" : "Prepare sua rota"}</h2>
                    <p>{deliveries.length ? "Todas as entregas foram processadas." : "Informe a partida e adicione as entregas."}</p>
                  </div>
                )}
              </aside>
            </section>

            <section className="start-card">
              <div className="section-title"><div><p>Configuração</p><h2>Local de Partida</h2></div>{start && <span className="confirmed">✓ Confirmado</span>}</div>
              <div className="start-grid">
                <label>CEP<input value={startForm.cep} onChange={(e) => setStartForm({ ...startForm, cep: e.target.value.replace(/\D/g, "").slice(0, 8) })} placeholder="00000-000" inputMode="numeric" /></label>
                <label>Número<input value={startForm.number} onChange={(e) => setStartForm({ ...startForm, number: e.target.value })} placeholder="123" inputMode="numeric" /></label>
                <button className="secondary" onClick={locateStart}>⌖ LOCALIZAR</button>
                <button className="secondary" onClick={useGpsStart}>◎ USAR GPS</button>
              </div>
              {startResults.length > 1 && startResults[0]?.accuracy !== "approximate" && <CandidateList results={startResults} onSelect={saveStart} />}
            </section>
          </>
        )}

        {activePage === "entregas" && (
          <section className="page-section">
            <header className="page-header"><div><p className="eyebrow">Cadastros</p><h1>Entregas</h1></div><div className="top-actions"><label className="secondary file-button">↑ Importar CSV/Excel<input type="file" accept=".csv,.xlsx" onChange={importDeliveries} /></label><button className="primary" onClick={() => setDeliveryOpen(true)}>+ ADICIONAR ENTREGA</button></div></header>
            {deliveryOpen && (
              <div className="delivery-form-card">
                <div className="section-title"><div><p>Novo cadastro</p><h2>Dados da entrega</h2></div><button className="icon-button" onClick={() => { setDeliveryOpen(false); setDeliveryPreview(null); setDeliveryResults([]); }}>×</button></div>
                <div className="delivery-grid">
                  <label>CEP<input value={deliveryForm.cep} onChange={(e) => { setDeliveryForm({ ...deliveryForm, cep: e.target.value.replace(/\D/g, "").slice(0, 8) }); setDeliveryPreview(null); setDeliveryResults([]); }} placeholder="00000-000" inputMode="numeric" /></label>
                  <label>Número<input value={deliveryForm.number} onChange={(e) => { setDeliveryForm({ ...deliveryForm, number: e.target.value }); setDeliveryPreview(null); setDeliveryResults([]); }} placeholder="123" inputMode="numeric" /></label>
                </div>
                <button className="primary" onClick={locateDelivery}>⌖ LOCALIZAR ENDEREÇO</button>
                {deliveryResults.length > 1 && deliveryResults[0]?.accuracy !== "approximate" && <CandidateList results={deliveryResults} onSelect={setDeliveryPreview} />}
                {deliveryPreview && (
                  <>
                    <AddressPreview result={deliveryPreview} />
                    <div className="preview-actions">
                      <button className="primary" onClick={() => addDelivery(deliveryPreview)}>✓ CONFIRMAR E ADICIONAR ENTREGA</button>
                      <button className="secondary" onClick={() => setDeliveryPreview(null)}>Alterar CEP ou número</button>
                    </div>
                  </>
                )}
              </div>
            )}
            <div className="delivery-table">
              <div className="table-head"><span>Ordem</span><span>Destinatário</span><span>Endereço</span><span>Status</span><span></span></div>
              {orderedDeliveries.map((d, i) => (
                <div className="table-row" key={d.id}>
                  <span className="order-number">{d.route_id === route?.id && d.position ? d.position : i + 1}</span>
                  <div><strong>{d.recipient}</strong><small>{d.phone || "Sem telefone"}</small></div>
                  <span>{d.address || `${d.cep}, ${d.number}`}</span>
                  <select
                    className={`status-select ${d.status}`}
                    value={d.status}
                    disabled={statusUpdatingId === d.id}
                    aria-label={`Status da Entrega ${d.position || i + 1}`}
                    onChange={(event) => updateDeliveryStatus(d, event.target.value)}
                  >
                    <option value="pending">Pendente</option>
                    <option value="completed">Concluída</option>
                    <option value="failed">Não realizada</option>
                    <option value="postponed">Adiada</option>
                  </select>
                  <button className="icon-button danger" onClick={() => removeDelivery(d.id)}>×</button>
                </div>
              ))}
              {!deliveries.length && <div className="empty-table">Nenhuma entrega cadastrada.</div>}
            </div>
          </section>
        )}

        {activePage === "historico" && <HistoryPanel onExport={exportReport} />}
      </main>
      <RouteChoiceDialog
        delivery={deliveryRouteChoice}
        busy={changingRouteTarget}
        onCancel={() => setDeliveryRouteChoice(null)}
        onConfirm={confirmDeliveryRouteChoice}
      />
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

function parseCsv(text) {
  const delimiter = text.split(/\r?\n/, 1)[0].includes(";") ? ";" : ",";
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const input = text.replace(/^\uFEFF/, "");
  for (let index = 0; index < input.length; index++) {
    const character = input[index];
    if (character === '"' && quoted && input[index + 1] === '"') {
      cell += '"';
      index++;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (character === delimiter && !quoted) {
      row.push(cell);
      cell = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && input[index + 1] === "\n") index++;
      row.push(cell);
      if (row.some((value) => String(value).trim())) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += character;
    }
  }
  row.push(cell);
  if (row.some((value) => String(value).trim())) rows.push(row);
  return rows;
}

function Stat({ label, value, icon, tone = "blue" }) {
  return <article className="stat-card"><div className={`stat-icon ${tone}`}>{icon}</div><div><span>{label}</span><strong>{value}</strong></div></article>;
}

function CandidateList({ results, onSelect }) {
  return (
    <div className="candidate-list">
      <p>Confirme o endereço correto:</p>
      {results.map((result, i) => <button key={i} onClick={() => onSelect(result)}><strong>⌖ {result.address}</strong><span>Usar este endereço</span></button>)}
    </div>
  );
}

function HistoryPanel({ onExport }) {
  const [routes, setRoutes] = useState([]);
  useEffect(() => { api("/api/routes").then(setRoutes).catch(() => setRoutes([])); }, []);
  return (
    <section className="page-section">
      <header className="page-header"><div><p className="eyebrow">Motorista</p><h1>Histórico de rotas</h1></div></header>
      <div className="history-grid">
        {routes.map((route) => (
          <article className="history-card" key={route.id}>
            <div className="history-icon">◷</div>
            <div><h3>{route.name}</h3><p>{new Date(route.created_at).toLocaleString("pt-BR")}</p><span>{route.distance_meters ? `${(route.distance_meters / 1000).toFixed(1)} km` : "Distância não disponível"}</span></div>
            <span className={`status ${route.status}`}>{route.status}</span>
            <button className="icon-button" onClick={() => onExport(route.id)} title="Exportar relatório">⇩</button>
          </article>
        ))}
        {!routes.length && <div className="empty-table">Nenhuma rota realizada ainda.</div>}
      </div>
    </section>
  );
}

export default App;
