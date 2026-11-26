// Read-only timing of the old and new dashboard API request paths.
// Run: node scripts/measure-dashboard.mjs
import "dotenv/config";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import User from "../models/User.js";

const base = process.env.BENCHMARK_API_URL || `http://localhost:${process.env.PORT || 5000}/api`;
const today = new Date();
const startDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-01`;
const endDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate()).padStart(2, "0")}`;

const measure = async (name, task) => {
  const started = performance.now();
  const result = await task();
  return { path: name, milliseconds: Math.round(performance.now() - started), ...result };
};

try {
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
  const user = await User.findOne({ status: "Active", role: "Data Analytics Manager" }).select("_id").lean();
  if (!user) throw new Error("No active Data Analytics Manager account is available for this benchmark.");
  const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: "5m" });
  const request = async (path) => {
    const response = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
    const body = await response.text();
    if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`);
    return { bytes: Buffer.byteLength(body), json: JSON.parse(body) };
  };
  const month = `startDate=${startDate}&endDate=${endDate}`;
  const old = await measure("previous dashboard requests", async () => {
    const [first, ...other] = await Promise.all([
      request("/leads?page=1&limit=250"), request("/followups"), request("/calls"),
      request("/tasks"), request("/users"), request(`/users/leaderboard?${month}`),
      request("/courses?includeInactive=true"),
    ]);
    let bytes = first.bytes + other.reduce((sum, result) => sum + result.bytes, 0);
    let requests = 7;
    for (let page = 2; page <= Math.ceil(Number(first.json.total || 0) / 250); page++) {
      const result = await request(`/leads?page=${page}&limit=250`);
      bytes += result.bytes;
      requests++;
    }
    return { requests, bytes };
  });
  const current = await measure("new dashboard requests", async () => {
    const results = await Promise.all([
      request(`/dashboard/stats?${month}`), request("/users"),
      request(`/users/leaderboard?${month}`), request("/courses?includeInactive=true"),
    ]);
    if (!Object.hasOwn(results[0].json.data || {}, "salesByDay")) {
      throw new Error("The running backend does not yet serve the updated dashboard summary.");
    }
    return { requests: results.length, bytes: results.reduce((sum, result) => sum + result.bytes, 0) };
  });
  console.table([old, current].map((row) => ({ ...row, kilobytes: (row.bytes / 1024).toFixed(1) })));
  const refreshes = await Promise.all([
    measure("follow-up refresh", async () => {
      const result = await request("/followups");
      return { bytes: result.bytes };
    }),
    measure("leaderboard refresh", async () => {
      const result = await request(`/users/leaderboard?${month}`);
      return { bytes: result.bytes };
    }),
  ]);
  console.table(refreshes.map((row) => ({ ...row, kilobytes: (row.bytes / 1024).toFixed(1) })));
  console.log("API request-group timing only; excludes browser rendering, login, and network conditions outside this machine.");
} catch (error) {
  console.error(`Benchmark could not finish: ${error.message}`);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
