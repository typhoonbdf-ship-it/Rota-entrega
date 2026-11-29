import { createClient } from "@supabase/supabase-js";
import {
  createHmac,
  pbkdf2Sync,
  randomBytes,
  timingSafeEqual
} from "node:crypto";

let supabase;

function getDatabase() {
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    throw Object.assign(new Error("Configure SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY nas variáveis da Vercel."), { status: 503 });
  }
  if (!supabase) {
    supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false }
    });
  }
  return supabase;
}

function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw Object.assign(new Error("Configure JWT_SECRET com pelo menos 32 caracteres nas variáveis da Vercel."), { status: 503 });
  }
  return secret;
}

function send(res, status, body) {
  return res.status(status).json(body);
}

function fail(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function getBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") {
    try {
      return JSON.parse(req.body);
    } catch {
      throw fail("Corpo da requisição inválido.");
    }
  }
  return {};
}

function getApiPath(req) {
  const rawUrl = req.url || "/";
  const pathname = new URL(rawUrl, `https://${req.headers.host || "vercel.app"}`).pathname.replace(/\/+$/, "") || "/";
  const routeParam = req.query?.path ?? req.query?.slug;
  const segments = Array.isArray(routeParam)
    ? routeParam.flatMap((segment) => String(segment).split("/"))
    : routeParam ? String(routeParam).split("/") : [];
  if (segments.length && decodeURIComponent(pathname).includes("[...path]")) {
    return `/api/${segments.filter(Boolean).join("/")}`;
  }

  const apiOffset = pathname.indexOf("/api/");
  if (apiOffset >= 0) return pathname.slice(apiOffset);
  if (pathname === "/api") return pathname;

  if (segments.length) return `/api/${segments.join("/")}`;

  return pathname.startsWith("/") ? `/api${pathname}` : `/api/${pathname}`;
}

function hashPassword(password, salt = randomBytes(16)) {
  const hash = pbkdf2Sync(password, salt, 120000, 32, "sha256");
  return `${salt.toString("base64url")}.${hash.toString("base64url")}`;
}

function passwordMatches(password, stored) {
  const [saltValue, hashValue] = String(stored || "").split(".");
  if (!saltValue || !hashValue) return false;
  try {
    const expected = Buffer.from(hashValue, "base64url");
    const actual = Buffer.from(hashPassword(password, Buffer.from(saltValue, "base64url")).split(".")[1], "base64url");
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

function signToken(user) {
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify({
    id: user.id,
    exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 7
  }));
  const content = `${header}.${payload}`;
  const signature = createHmac("sha256", getJwtSecret()).update(content).digest("base64url");
  return `${content}.${signature}`;
}

async function authenticatedUser(req, database) {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
  if (!token) throw fail("Autenticação necessária.", 401);
  const [headerPart, payloadPart, signaturePart] = token.split(".");
  if (!headerPart || !payloadPart || !signaturePart) throw fail("Sessão inválida ou expirada.", 401);
  try {
    const header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8"));
    if (header.alg !== "HS256") throw new Error("Invalid JWT algorithm");
    const expected = createHmac("sha256", getJwtSecret()).update(`${headerPart}.${payloadPart}`).digest();
    const actual = Buffer.from(signaturePart, "base64url");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error("Invalid JWT signature");
    const payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
    if (!payload.id || payload.exp <= Math.floor(Date.now() / 1000)) throw new Error("Expired JWT");
    const { data: user, error } = await database
      .from("users").select("id,name,email,role").eq("id", payload.id).maybeSingle();
    if (error) throw fail("Não foi possível validar a conta.", 500);
    if (!user) throw fail("Sessão inválida ou expirada.", 401);
    return user;
  } catch (error) {
    if (error.status) throw error;
    throw fail("Sessão inválida ou expirada.", 401);
  }
}

async function externalJson(url) {
  let response;
  try {
    response = await fetch(url, {
      headers: {
        accept: "application/json",
        "user-agent": "RotaInteligente/1.0 (delivery route planner)"
      },
      signal: AbortSignal.timeout(12000)
    });
  } catch {
    throw fail("Serviço de mapas indisponível. Tente novamente em instantes.", 502);
  }
  if (!response.ok) throw fail(`Serviço externo respondeu ${response.status}. Tente novamente.`, 502);
  return response.json();
}

const normalize = (value) => String(value || "")
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, " ")
  .trim();

async function findAddress(database, cepInput, numberInput) {
  const cep = String(cepInput || "").replace(/\D/g, "");
  const number = String(numberInput || "").trim();
  if (!/^\d{8}$/.test(cep)) throw fail("Digite um CEP brasileiro válido com 8 números.");
  if (!number) throw fail("Digite o número do endereço.");

  const cacheKey = `${cep}:${number.toLowerCase()}`;
  const { data: cached, error: cacheReadError } = await database
    .from("address_cache").select("result_json").eq("cache_key", cacheKey).maybeSingle();
  if (!cacheReadError && cached) return cached.result_json;

  const cepData = await externalJson(`https://viacep.com.br/ws/${cep}/json/`);
  if (cepData.erro) throw fail("CEP não encontrado. Confira os 8 números.", 404);
  if (!cepData.logradouro) throw fail("Este CEP não informa uma rua. Confira o CEP ou use a localização GPS.", 404);

  const street = cepData.logradouro;
  const city = cepData.localidade;
  const state = cepData.uf;
  const requestedStreet = normalize(street);
  const requestedCity = normalize(city);
  const exactQuery = [street, number, cepData.bairro, city, state, "Brasil"].filter(Boolean).join(", ");
  const photonExact = new URL("https://photon.komoot.io/api/");
  photonExact.searchParams.set("q", exactQuery);
  photonExact.searchParams.set("limit", "12");

  let exactFeatures = [];
  try {
    const exactData = await externalJson(photonExact);
    exactFeatures = (exactData.features || []).filter((feature) => {
      const properties = feature.properties || {};
      const candidateStreet = normalize(properties.street || properties.name);
      const candidateCity = normalize(properties.city || properties.locality || properties.town || properties.village);
      const candidateCep = String(properties.postcode || "").replace(/\D/g, "");
      const streetMatches = Boolean(candidateStreet && (
        candidateStreet === requestedStreet
        || candidateStreet.includes(requestedStreet)
        || requestedStreet.includes(candidateStreet)
      ));
      const cityMatches = !candidateCity || candidateCity === requestedCity || candidateCity.includes(requestedCity);
      const cepMatches = !candidateCep || candidateCep === cep;
      return String(properties.housenumber || "").trim().toLowerCase() === number.toLowerCase()
        && streetMatches && cityMatches && cepMatches;
    });
  } catch {
    exactFeatures = [];
  }

  let results = exactFeatures.slice(0, 5).map((feature) => ({
    latitude: feature.geometry.coordinates[1],
    longitude: feature.geometry.coordinates[0],
    address: `${street}, ${feature.properties.housenumber}, ${cepData.bairro ? `${cepData.bairro}, ` : ""}${city} - ${state}`,
    accuracy: "exact",
    numberMatched: true
  }));

  if (!results.length) {
    const fallbackUrl = new URL("https://photon.komoot.io/api/");
    fallbackUrl.searchParams.set("q", [street, cepData.bairro, city, state, "Brasil"].filter(Boolean).join(", "));
    fallbackUrl.searchParams.set("limit", "12");
    let features = [];
    try {
      features = (await externalJson(fallbackUrl)).features || [];
    } catch {
      features = [];
    }
    features = features.filter((feature) => {
      const properties = feature.properties || {};
      const candidateStreet = normalize(properties.street || properties.name);
      const candidateCity = normalize(properties.city || properties.locality || properties.town || properties.village);
      const candidateCep = String(properties.postcode || "").replace(/\D/g, "");
      const streetMatches = Boolean(candidateStreet && (
        candidateStreet === requestedStreet
        || candidateStreet.includes(requestedStreet)
        || requestedStreet.includes(candidateStreet)
      ));
      const cityMatches = !candidateCity || candidateCity === requestedCity || candidateCity.includes(requestedCity);
      const cepMatches = !candidateCep || candidateCep === cep;
      return streetMatches && cityMatches && cepMatches;
    });

    if (!features.length) {
      const nominatimUrl = new URL("https://nominatim.openstreetmap.org/search");
      nominatimUrl.searchParams.set("street", street);
      nominatimUrl.searchParams.set("city", city);
      nominatimUrl.searchParams.set("state", state);
      nominatimUrl.searchParams.set("postalcode", cep);
      nominatimUrl.searchParams.set("country", "Brazil");
      nominatimUrl.searchParams.set("format", "jsonv2");
      nominatimUrl.searchParams.set("limit", "5");
      const nominatimResults = await externalJson(nominatimUrl);
      results = nominatimResults.map((item) => ({
        latitude: Number(item.lat),
        longitude: Number(item.lon),
        address: `Ponto aproximado na ${street}, ${number} (número não localizado), ${city} - ${state}`,
        accuracy: "approximate",
        numberMatched: false
      }));
    } else {
      features.sort((a, b) => {
        const aCep = String(a.properties?.postcode || "").replace(/\D/g, "") === cep ? 1 : 0;
        const bCep = String(b.properties?.postcode || "").replace(/\D/g, "") === cep ? 1 : 0;
        return bCep - aCep;
      });
      results = features.slice(0, 5).map((feature) => ({
        latitude: feature.geometry.coordinates[1],
        longitude: feature.geometry.coordinates[0],
        address: `Ponto aproximado na ${street}, ${number} (número não localizado), ${cepData.bairro ? `${cepData.bairro}, ` : ""}${city} - ${state}`,
        accuracy: "approximate",
        numberMatched: false
      }));
    }
  }

  const result = { cep: cepData, results };
  if (results.length) {
    const { error } = await database.from("address_cache").upsert({
      cache_key: cacheKey,
      result_json: result,
      created_at: new Date().toISOString()
    });
    if (error) console.warn("Address cache write failed:", error.code);
  }
  return result;
}

async function optimizeRoute(points, preferredFirstStop = null) {
  if (points.length < 2) throw fail("Adicione uma entrega para calcular a rota.");
  if (points.length > 100) throw fail("O serviço gratuito aceita até 99 entregas por cálculo. Divida esta lista em rotas menores.");
  const coordinates = points.map((point) => `${point.longitude},${point.latitude}`).join(";");
  const table = await externalJson(`https://router.project-osrm.org/table/v1/driving/${coordinates}?annotations=distance,duration`);
  if (table.code !== "Ok" || !table.durations) throw fail("Não foi possível calcular tempos pela malha viária.", 502);

  const durations = table.durations;
  if (
    preferredFirstStop !== null
    && (!Number.isInteger(preferredFirstStop) || preferredFirstStop < 1 || preferredFirstStop >= points.length)
  ) throw fail("A entrega escolhida não pertence às paradas pendentes desta rota.");
  const remaining = new Set(Array.from({ length: points.length - 1 }, (_, index) => index + 1));
  const nearestFirstStop = preferredFirstStop ?? [...remaining]
    .filter((index) => Number.isFinite(durations[0][index]))
    .sort((first, second) => durations[0][first] - durations[0][second])[0];
  if (nearestFirstStop === undefined) throw fail("Não foi possível encontrar uma entrega alcançável a partir da origem.", 502);
  const order = [0, nearestFirstStop];
  remaining.delete(nearestFirstStop);
  while (remaining.size) {
    const current = order[order.length - 1];
    const candidates = [...remaining].filter((index) => Number.isFinite(durations[current][index]));
    if (!candidates.length) throw fail("Uma ou mais entregas não têm ligação viária disponível.", 502);
    const next = candidates.sort((a, b) => durations[current][a] - durations[current][b])[0];
    order.push(next);
    remaining.delete(next);
  }

  const routeDuration = (sequence) => sequence.slice(1).reduce((total, pointIndex, index) => {
    const duration = durations[sequence[index]][pointIndex];
    return total + (Number.isFinite(duration) ? duration : Number.POSITIVE_INFINITY);
  }, 0);
  const segmentsCross = (startA, endA, startB, endB) => {
    const orientation = (first, second, third) => (
      (second.longitude - first.longitude) * (third.latitude - first.latitude)
      - (second.latitude - first.latitude) * (third.longitude - first.longitude)
    );
    const first = orientation(startA, endA, startB);
    const second = orientation(startA, endA, endB);
    const third = orientation(startB, endB, startA);
    const fourth = orientation(startB, endB, endA);
    return first * second < 0 && third * fourth < 0;
  };
  const countStopLinkCrossings = (sequence) => {
    let crossings = 0;
    for (let first = 0; first < sequence.length - 1; first++) {
      for (let second = first + 2; second < sequence.length - 1; second++) {
        if (segmentsCross(
          points[sequence[first]],
          points[sequence[first + 1]],
          points[sequence[second]],
          points[sequence[second + 1]]
        )) crossings++;
      }
    }
    return crossings;
  };
  const countChangedEdgeCrossings = (sequence, changedEdges) => {
    let crossings = 0;
    for (const changedEdge of changedEdges) {
      for (let edge = 0; edge < sequence.length - 1; edge++) {
        if (changedEdges.includes(edge) || Math.abs(changedEdge - edge) <= 1) continue;
        if (segmentsCross(
          points[sequence[changedEdge]],
          points[sequence[changedEdge + 1]],
          points[sequence[edge]],
          points[sequence[edge + 1]]
        )) crossings++;
      }
    }
    for (let first = 0; first < changedEdges.length; first++) {
      for (let second = first + 1; second < changedEdges.length; second++) {
        const firstEdge = changedEdges[first];
        const secondEdge = changedEdges[second];
        if (Math.abs(firstEdge - secondEdge) <= 1) continue;
        if (segmentsCross(
          points[sequence[firstEdge]],
          points[sequence[firstEdge + 1]],
          points[sequence[secondEdge]],
          points[sequence[secondEdge + 1]]
        )) crossings++;
      }
    }
    return crossings;
  };

  const crossingPenaltySeconds = 120;
  let currentDuration = routeDuration(order);
  let currentCrossings = countStopLinkCrossings(order);
  for (let pass = 0; pass < 5; pass++) {
    let bestOrder = order;
    let bestDuration = currentDuration;
    let bestCrossings = currentCrossings;
    let bestScore = currentDuration + currentCrossings * crossingPenaltySeconds;

    for (let first = 2; first < order.length - 1; first++) {
      for (let last = first + 1; last < order.length; last++) {
        const candidate = [
          ...order.slice(0, first),
          ...order.slice(first, last + 1).reverse(),
          ...order.slice(last + 1)
        ];
        const candidateDuration = routeDuration(candidate);
        if (candidateDuration >= bestScore) continue;

        const changedEdges = [first - 1];
        if (last < order.length - 1) changedEdges.push(last);
        const candidateCrossings = currentCrossings
          - countChangedEdgeCrossings(order, changedEdges)
          + countChangedEdgeCrossings(candidate, changedEdges);
        const candidateScore = candidateDuration + candidateCrossings * crossingPenaltySeconds;
        if (candidateScore + 1 < bestScore) {
          bestOrder = candidate;
          bestDuration = candidateDuration;
          bestCrossings = candidateCrossings;
          bestScore = candidateScore;
        }
      }
    }

    if (bestOrder === order) break;
    order.splice(0, order.length, ...bestOrder);
    currentDuration = bestDuration;
    currentCrossings = bestCrossings;
  }

  const orderedPoints = order.map((index) => points[index]);
  const routeCoordinates = orderedPoints.map((point) => `${point.longitude},${point.latitude}`).join(";");
  const routeData = await externalJson(`https://router.project-osrm.org/route/v1/driving/${routeCoordinates}?overview=full&geometries=geojson&steps=true`);
  if (routeData.code !== "Ok" || !routeData.routes?.[0]) throw fail("Não foi possível obter o trajeto pelas ruas.", 502);
  const route = routeData.routes[0];
  return { order, ...route, guidance: buildGuidance(route) };
}

function buildGuidance(route) {
  const firstLeg = route.legs?.[0];
  const steps = firstLeg?.steps || [];
  const nextManeuverIndex = steps.findIndex((item) => !["depart", "arrive"].includes(item.maneuver?.type));
  const step = nextManeuverIndex >= 0
    ? steps[nextManeuverIndex]
    : steps.find((item) => item.maneuver?.type === "depart") || steps[0];
  if (!step) return null;
  const distanceToStep = nextManeuverIndex >= 0
    ? steps.slice(0, nextManeuverIndex).reduce((total, item) => total + (item.distance || 0), 0)
    : firstLeg?.distance || 0;
  const durationToStep = nextManeuverIndex >= 0
    ? steps.slice(0, nextManeuverIndex).reduce((total, item) => total + (item.duration || 0), 0)
    : firstLeg?.duration || 0;

  const maneuver = step.maneuver || {};
  const actionLabels = {
    depart: "Inicie o trajeto",
    turn: "Vire",
    "new name": "Siga",
    continue: "Continue",
    merge: "Entre",
    "on ramp": "Acesse a entrada",
    "off ramp": "Saia pela",
    fork: "Mantenha-se",
    "end of road": "No fim da via, vire",
    roundabout: "Na rotatória, siga pela saída",
    rotary: "Na rotatória, siga pela saída",
    arrive: "Você chegou ao destino"
  };
  const directions = {
    left: "à esquerda",
    right: "à direita",
    slight_left: "levemente à esquerda",
    slight_right: "levemente à direita",
    sharp_left: "acentuadamente à esquerda",
    sharp_right: "acentuadamente à direita",
    straight: "em frente",
    uturn: "faça o retorno"
  };
  const action = actionLabels[maneuver.type] || "Continue";
  const modifier = directions[maneuver.modifier];
  const name = step.name ? ` na ${step.name}` : "";
  const instruction = nextManeuverIndex < 0
    ? (step.name ? `Siga pela ${step.name}` : "Siga o percurso destacado")
    : `${action}${modifier ? ` ${modifier}` : ""}${name}`;
  const legCoordinates = steps.flatMap((legStep) => legStep.geometry?.coordinates || []);
  const uniqueLegCoordinates = legCoordinates.filter((coordinate, index) => (
    index === 0
    || coordinate[0] !== legCoordinates[index - 1][0]
    || coordinate[1] !== legCoordinates[index - 1][1]
  ));
  return {
    instruction,
    street: step.name || "",
    hasUpcomingManeuver: nextManeuverIndex >= 0,
    maneuver: maneuver.type || "continue",
    modifier: maneuver.modifier || "",
    stepDistanceMeters: Math.round(distanceToStep),
    stepDurationSeconds: Math.round(durationToStep),
    distanceMeters: Math.round(firstLeg?.distance || 0),
    durationSeconds: Math.round(firstLeg?.duration || 0),
    geometry: uniqueLegCoordinates.length > 1
      ? { type: "LineString", coordinates: uniqueLegCoordinates }
      : null
  };
}

async function runApi(req, res, database) {
  const pathname = getApiPath(req);
  const method = req.method.toUpperCase();
  const body = getBody(req);

  if (pathname === "/api/auth/register" && method === "POST") {
    if (!body.name?.trim() || !body.email?.trim() || body.password?.length < 6) {
      return send(res, 400, { error: "Informe nome, e-mail válido e senha com pelo menos 6 caracteres." });
    }
    const email = body.email.trim().toLowerCase();
    const { data: user, error } = await database.from("users")
      .insert({ name: body.name.trim(), email, password_hash: hashPassword(body.password) })
      .select("id,name,email,role").single();
    if (error?.code === "23505") return send(res, 409, { error: "Este e-mail já está cadastrado." });
    if (error) throw fail("Não foi possível criar a conta.", 500);
    return send(res, 201, { token: signToken(user), user });
  }

  if (pathname === "/api/auth/login" && method === "POST") {
    if (!body.email?.trim() || !body.password) {
      return send(res, 400, { error: "Informe e-mail e senha." });
    }
    const { data: user, error } = await database.from("users").select("*")
      .eq("email", body.email?.trim().toLowerCase()).maybeSingle();
    if (error) throw fail("Não foi possível acessar a conta.", 500);
    if (!user || !passwordMatches(body.password || "", user.password_hash)) {
      return send(res, 401, { error: "E-mail ou senha inválidos." });
    }
    const publicUser = { id: user.id, name: user.name, email: user.email, role: user.role };
    return send(res, 200, { token: signToken(publicUser), user: publicUser });
  }

  if (pathname === "/api/me" && method === "GET") {
    if (!req.headers.authorization) return send(res, 200, { user: null });
    try {
      const currentUser = await authenticatedUser(req, database);
      return send(res, 200, { user: currentUser });
    } catch (error) {
      if (error.status === 401) return send(res, 200, { user: null });
      throw error;
    }
  }

  const user = await authenticatedUser(req, database);

  if (pathname === "/api/geocode" && method === "POST") {
    return send(res, 200, await findAddress(database, body.cep, body.number));
  }

  if (pathname === "/api/reverse-geocode" && method === "POST") {
    const url = new URL("https://nominatim.openstreetmap.org/reverse");
    url.searchParams.set("lat", String(body.latitude));
    url.searchParams.set("lon", String(body.longitude));
    url.searchParams.set("format", "jsonv2");
    return send(res, 200, { result: await externalJson(url) });
  }

  if (pathname === "/api/start" && method === "GET") {
    const { data, error } = await database.from("starts").select("*").eq("user_id", user.id)
      .order("id", { ascending: false }).limit(1).maybeSingle();
    if (error) throw fail("Não foi possível carregar o local de partida.", 500);
    return send(res, 200, data);
  }

  if (pathname === "/api/start" && method === "POST") {
    if (!body.address?.trim() || !Number.isFinite(Number(body.latitude)) || !Number.isFinite(Number(body.longitude))) {
      return send(res, 400, { error: "Localize um CEP e confirme o ponto de partida." });
    }
    const { data, error } = await database.from("starts").insert({
      user_id: user.id,
      address: body.address,
      cep: body.cep || null,
      number: body.number || null,
      latitude: body.latitude,
      longitude: body.longitude
    }).select("*").single();
    if (error) throw fail("Não foi possível salvar o ponto de partida.", 500);
    return send(res, 201, data);
  }

  if (pathname === "/api/deliveries" && method === "GET") {
    const { data, error } = await database.from("deliveries").select("*").eq("user_id", user.id)
      .order("route_id", { ascending: false, nullsFirst: false }).order("position").order("id");
    if (error) throw fail("Não foi possível carregar as entregas.", 500);
    return send(res, 200, data);
  }

  if (pathname === "/api/deliveries" && method === "POST") {
    if (!Number.isFinite(Number(body.latitude)) || !Number.isFinite(Number(body.longitude))) {
      return send(res, 400, { error: "Localize primeiro o CEP e número." });
    }
    const { count, error: countError } = await database.from("deliveries").select("id", { count: "exact", head: true }).eq("user_id", user.id);
    if (countError) throw fail("Não foi possível cadastrar a entrega.", 500);
    const { data, error } = await database.from("deliveries").insert({
      user_id: user.id,
      recipient: body.recipient?.trim() || `Entrega ${(count || 0) + 1}`,
      cep: body.cep || null,
      number: body.number || null,
      complement: body.complement || null,
      neighborhood: body.neighborhood || null,
      city: body.city || null,
      state: body.state || null,
      phone: body.phone || null,
      notes: body.notes || null,
      address: body.address || null,
      latitude: body.latitude,
      longitude: body.longitude,
      priority: body.priority ? 1 : 0,
      position: body.position || 0
    }).select("*").single();
    if (error) throw fail("Não foi possível cadastrar a entrega.", 500);
    return send(res, 201, data);
  }

  const deliveryMatch = pathname.match(/^\/api\/deliveries\/(\d+)$/);
  if (deliveryMatch && method === "PUT") {
    const { data: current, error: readError } = await database.from("deliveries").select("*")
      .eq("id", deliveryMatch[1]).eq("user_id", user.id).maybeSingle();
    if (readError) throw fail("Não foi possível carregar a entrega.", 500);
    if (!current) return send(res, 404, { error: "Entrega não encontrada." });
    const delivery = { ...current, ...body };
    if (!["pending", "completed", "failed", "postponed"].includes(delivery.status)) {
      return send(res, 400, { error: "Status de entrega inválido." });
    }
    const { data, error } = await database.from("deliveries").update({
      recipient: delivery.recipient, cep: delivery.cep, number: delivery.number,
      complement: delivery.complement, neighborhood: delivery.neighborhood, city: delivery.city,
      state: delivery.state, phone: delivery.phone, notes: delivery.notes, address: delivery.address,
      latitude: delivery.latitude, longitude: delivery.longitude, priority: delivery.priority ? 1 : 0,
      position: delivery.position || 0,
      status: delivery.status,
      completed_at: delivery.status === "completed" ? (delivery.completed_at || new Date().toISOString()) : null
    }).eq("id", deliveryMatch[1]).eq("user_id", user.id).select("*").single();
    if (error) throw fail("Não foi possível atualizar a entrega.", 500);
    if (delivery.status !== current.status && current.route_id) {
      const { error: eventError } = await database.from("route_events").insert({
        route_id: current.route_id,
        delivery_id: current.id,
        event_type: delivery.status,
        details: { previous_status: current.status, source: "delivery_status_editor" }
      });
      if (eventError) throw fail("Status atualizado, mas não foi possível registrar no histórico da rota.", 500);
    }
    return send(res, 200, data);
  }

  if (deliveryMatch && method === "DELETE") {
    const { error } = await database.from("deliveries").delete().eq("id", deliveryMatch[1]).eq("user_id", user.id);
    if (error) throw fail("Não foi possível excluir a entrega.", 500);
    return res.status(204).end();
  }

  if (pathname === "/api/routes/generate" && method === "POST") {
    const { data: deliveries, error: deliveriesError } = await database.from("deliveries").select("*")
      .eq("user_id", user.id).eq("status", "pending").order("position").order("id");
    if (deliveriesError) throw fail("Não foi possível carregar as entregas pendentes.", 500);
    if (!deliveries.length) return send(res, 400, { error: "Adicione pelo menos uma entrega." });
    let start;
    if (body.origin) {
      if (
        !body.origin.address?.trim()
        || !Number.isFinite(Number(body.origin.latitude))
        || !Number.isFinite(Number(body.origin.longitude))
      ) return send(res, 400, { error: "Localize e confirme o CEP de partida alternativo." });
      start = {
        id: null,
        address: body.origin.address.trim(),
        cep: body.origin.cep || null,
        number: body.origin.number || null,
        latitude: Number(body.origin.latitude),
        longitude: Number(body.origin.longitude)
      };
    } else {
      let startQuery = database.from("starts").select("*").eq("user_id", user.id);
      if (body.startId) startQuery = startQuery.eq("id", body.startId);
      const { data, error: startError } = await startQuery.order("id", { ascending: false }).limit(1).maybeSingle();
      if (startError) throw fail("Não foi possível carregar o local de partida.", 500);
      if (!data) return send(res, 400, { error: "Configure o local de partida." });
      start = data;
    }
    const result = await optimizeRoute([
      { latitude: start.latitude, longitude: start.longitude },
      ...deliveries.map((delivery) => ({ latitude: delivery.latitude, longitude: delivery.longitude }))
    ]);
    const storedGeometry = {
      ...result.geometry,
      origin: {
        address: start.address,
        cep: start.cep,
        number: start.number,
        latitude: start.latitude,
        longitude: start.longitude
      }
    };
    const { data: route, error: routeError } = await database.from("routes").insert({
      user_id: user.id,
      name: body.name || `Rota ${new Date().toLocaleDateString("pt-BR")}`,
      status: "planned",
      start_id: start.id || null,
      distance_meters: result.distance,
      duration_seconds: result.duration,
      geometry: storedGeometry
    }).select("*").single();
    if (routeError) throw fail("Não foi possível salvar a rota.", 500);
    for (let position = 1; position < result.order.length; position++) {
      const delivery = deliveries[result.order[position] - 1];
      const { error } = await database.from("deliveries").update({ route_id: route.id, position })
        .eq("id", delivery.id).eq("user_id", user.id);
      if (error) throw fail("A rota foi criada, mas uma entrega não pôde ser ordenada.", 500);
    }
    const { error: eventError } = await database.from("route_events").insert({
      route_id: route.id,
      event_type: "generated",
      details: { distance: result.distance, duration: result.duration }
    });
    if (eventError) throw fail("A rota foi criada, mas o histórico não pôde ser salvo.", 500);
    const { data: ordered, error: orderedError } = await database.from("deliveries").select("*")
      .eq("route_id", route.id).eq("user_id", user.id).order("position");
    if (orderedError) throw fail("A rota foi criada, mas não pôde ser carregada.", 500);
    return send(res, 200, {
      route,
      deliveries: ordered,
      geometry: result.guidance?.geometry || result.geometry,
      guidance: result.guidance
    });
  }

  const completeMatch = pathname.match(/^\/api\/routes\/(\d+)\/complete\/(\d+)$/);
  if (completeMatch && method === "POST") {
    const { data: delivery, error: readError } = await database.from("deliveries").select("*")
      .eq("id", completeMatch[2]).eq("route_id", completeMatch[1]).eq("user_id", user.id).maybeSingle();
    if (readError) throw fail("Não foi possível carregar a entrega.", 500);
    if (!delivery) return send(res, 404, { error: "Entrega não encontrada nesta rota." });
    const status = ["completed", "failed", "postponed"].includes(body.status) ? body.status : "completed";
    const { data, error } = await database.from("deliveries").update({
      status,
      completed_at: status === "completed" ? new Date().toISOString() : null
    }).eq("id", delivery.id).select("*").single();
    if (error) throw fail("Não foi possível atualizar o status da entrega.", 500);
    const { error: eventError } = await database.from("route_events").insert({
      route_id: Number(completeMatch[1]),
      delivery_id: delivery.id,
      event_type: status,
      details: body.reason || null
    });
    if (eventError) throw fail("Entrega atualizada, mas o histórico não pôde ser salvo.", 500);
    return send(res, 200, data);
  }

  const statusMatch = pathname.match(/^\/api\/routes\/(\d+)\/status$/);
  if (statusMatch && method === "POST") {
    if (!["planned", "active", "paused", "completed"].includes(body.status)) return send(res, 400, { error: "Status inválido." });
    const { data, error } = await database.from("routes").update({
      status: body.status,
      updated_at: new Date().toISOString()
    }).eq("id", statusMatch[1]).eq("user_id", user.id).select("*").maybeSingle();
    if (error) throw fail("Não foi possível atualizar a rota.", 500);
    if (!data) return send(res, 404, { error: "Rota não encontrada." });
    return send(res, 200, data);
  }

  if (pathname === "/api/routes" && method === "GET") {
    const { data, error } = await database.from("routes").select("*").eq("user_id", user.id).order("id", { ascending: false });
    if (error) throw fail("Não foi possível carregar o histórico de rotas.", 500);
    return send(res, 200, data);
  }

  const recalculateMatch = pathname.match(/^\/api\/routes\/(\d+)\/recalculate$/);
  if (recalculateMatch && method === "POST") {
    const { data: route, error: routeError } = await database.from("routes").select("*")
      .eq("id", recalculateMatch[1]).eq("user_id", user.id).maybeSingle();
    if (routeError) throw fail("Não foi possível carregar a rota.", 500);
    if (!route) return send(res, 404, { error: "Rota não encontrada." });
    const storedGeometry = typeof route.geometry === "string" ? JSON.parse(route.geometry) : route.geometry;
    const origin = Number.isFinite(Number(body.latitude)) && Number.isFinite(Number(body.longitude))
      ? { latitude: Number(body.latitude), longitude: Number(body.longitude) }
      : storedGeometry?.origin && Number.isFinite(Number(storedGeometry.origin.latitude))
        ? { latitude: Number(storedGeometry.origin.latitude), longitude: Number(storedGeometry.origin.longitude) }
        : await database.from("starts").select("latitude,longitude").eq("id", route.start_id).eq("user_id", user.id).single()
        .then(({ data, error }) => {
          if (error || !data) throw fail("Não foi possível encontrar a origem desta rota.", 500);
          return data;
        });
    const { data: pending, error: pendingError } = await database.from("deliveries").select("*")
      .eq("route_id", route.id).eq("user_id", user.id).eq("status", "pending")
      .order("position");
    if (pendingError) throw fail("Não foi possível carregar as entregas restantes.", 500);
    if (!pending.length) return send(res, 200, { route, deliveries: [], geometry: null, distance: 0, duration: 0 });
    const preferredStopIndex = body.deliveryId
      ? pending.findIndex((delivery) => String(delivery.id) === String(body.deliveryId)) + 1
      : null;
    if (body.deliveryId && preferredStopIndex === 0) {
      return send(res, 400, { error: "A entrega escolhida não está pendente nesta rota." });
    }
    const result = await optimizeRoute(
      [origin, ...pending.map((delivery) => ({ latitude: delivery.latitude, longitude: delivery.longitude }))],
      preferredStopIndex
    );
    const updatedGeometry = {
      ...result.geometry,
      origin: {
        ...(storedGeometry?.origin || {}),
        latitude: origin.latitude,
        longitude: origin.longitude
      }
    };
    for (let position = 1; position < result.order.length; position++) {
      const delivery = pending[result.order[position] - 1];
      const { error } = await database.from("deliveries").update({ position }).eq("id", delivery.id).eq("user_id", user.id);
      if (error) throw fail("Não foi possível atualizar a sequência da rota.", 500);
    }
    const { data: updatedRoute, error: updateError } = await database.from("routes").update({
      distance_meters: result.distance,
      duration_seconds: result.duration,
      geometry: updatedGeometry,
      updated_at: new Date().toISOString()
    }).eq("id", route.id).eq("user_id", user.id).select("*").single();
    if (updateError) throw fail("Não foi possível salvar a nova rota.", 500);
    const { data: ordered, error: orderedError } = await database.from("deliveries").select("*")
      .eq("route_id", route.id).eq("user_id", user.id).order("position");
    if (orderedError) throw fail("Não foi possível carregar a nova sequência.", 500);
    return send(res, 200, {
      route: updatedRoute,
      deliveries: ordered,
      geometry: result.guidance?.geometry || result.geometry,
      guidance: result.guidance,
      distance: result.distance,
      duration: result.duration
    });
  }

  const routeMatch = pathname.match(/^\/api\/routes\/(\d+)$/);
  if (routeMatch && method === "GET") {
    const { data: route, error: routeError } = await database.from("routes").select("*")
      .eq("id", routeMatch[1]).eq("user_id", user.id).maybeSingle();
    if (routeError) throw fail("Não foi possível carregar a rota.", 500);
    if (!route) return send(res, 404, { error: "Rota não encontrada." });
    const { data: deliveries, error } = await database.from("deliveries").select("*")
      .eq("route_id", route.id).eq("user_id", user.id).order("position");
    if (error) throw fail("Não foi possível carregar as paradas.", 500);
    return send(res, 200, { route, deliveries });
  }

  const reportMatch = pathname.match(/^\/api\/report\/(\d+)$/);
  if (reportMatch && method === "GET") {
    const { data: route, error: routeError } = await database.from("routes").select("id")
      .eq("id", reportMatch[1]).eq("user_id", user.id).maybeSingle();
    if (routeError) throw fail("Não foi possível carregar a rota.", 500);
    if (!route) return send(res, 404, { error: "Rota não encontrada." });
    const { data: deliveries, error } = await database.from("deliveries").select("*")
      .eq("route_id", route.id).eq("user_id", user.id).order("position");
    if (error) throw fail("Não foi possível exportar o relatório.", 500);
    const rows = [["Ordem", "Destinatário", "Endereço", "CEP", "Status"], ...deliveries.map((delivery, index) => [
      index + 1, delivery.recipient, delivery.address || "", delivery.cep || "", delivery.status
    ])];
    const csv = rows.map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(",")).join("\r\n");
    res.setHeader("content-type", "text/csv; charset=utf-8");
    res.setHeader("content-disposition", `attachment; filename="rota-${route.id}.csv"`);
    return res.status(200).send(`\ufeff${csv}`);
  }

  return send(res, 404, { error: "Rota da API não encontrada." });
}

export default {
  async fetch(request) {
    const requestUrl = new URL(request.url);
    const query = {};
    for (const [key, value] of requestUrl.searchParams) {
      if (key in query) query[key] = Array.isArray(query[key]) ? [...query[key], value] : [query[key], value];
      else query[key] = value;
    }

    let body;
    if (!["GET", "HEAD"].includes(request.method.toUpperCase())) {
      const contentType = request.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        try {
          body = await request.json();
        } catch {
          body = {};
        }
      }
    }

    const fileRouteMatch = requestUrl.pathname.match(/^\/api\/(?:%5B\.\.\.path%5D|\[\.\.\.path\])\/?$/i);
    if (fileRouteMatch && !query.path) {
      const rewrittenPath = requestUrl.searchParams.get("path");
      if (rewrittenPath) query.path = rewrittenPath.split("/").filter(Boolean);
    }

    const req = {
      url: `${requestUrl.pathname}${requestUrl.search}`,
      method: request.method,
      headers: Object.fromEntries(request.headers.entries()),
      query,
      body
    };
    const responseState = {
      statusCode: 200,
      headers: new Headers({ "cache-control": "no-store" }),
      body: null
    };
    const res = {
      status(code) {
        responseState.statusCode = code;
        return this;
      },
      json(value) {
        responseState.headers.set("content-type", "application/json; charset=utf-8");
        responseState.body = JSON.stringify(value);
        return this;
      },
      send(value) {
        responseState.body = value;
        return this;
      },
      end() {
        responseState.body = null;
        return this;
      },
      setHeader(name, value) {
        responseState.headers.set(name, value);
      }
    };

    try {
      await runApi(req, res, getDatabase());
    } catch (error) {
      const status = error.status || 500;
      if (status >= 500) console.error("API request failed:", error.message);
      responseState.statusCode = status;
      responseState.headers.set("content-type", "application/json; charset=utf-8");
      responseState.body = JSON.stringify({
        error: status === 500 ? "Erro interno. Tente novamente." : error.message
      });
    }

    if (responseState.statusCode === 204 || request.method.toUpperCase() === "HEAD") {
      return new Response(null, { status: responseState.statusCode, headers: responseState.headers });
    }
    return new Response(responseState.body, {
      status: responseState.statusCode,
      headers: responseState.headers
    });
  }
};
