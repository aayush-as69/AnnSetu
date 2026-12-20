// Seed local proposals through the same HTTP endpoint as the measured scenario.
import fs from "node:fs";
const base = process.env.APP_URL;
if (!/^http:\/\/(localhost|127\.0\.0\.1):[0-9]+$/.test(base) || process.env.ANNSETU_ENV !== "local")
  throw Error("Local fixtures only");
const iso = (mins) => new Date(Date.now() + mins * 60000).toISOString();
const headers = { "Content-Type": "application/json", Origin: base };
for (const email of JSON.parse(fs.readFileSync("loadtest/users.json", "utf8")).donor) {
  const session = await fetch(base + "/api/auth/login", {
    method: "POST",
    redirect: "error",
    headers,
    body: JSON.stringify({ email, password: process.env.LOADTEST_PASSWORD }),
  });
  if (!session.ok) throw Error("Fixture login failed");
  if (!session.headers.has("set-cookie"))
    throw Error("No cookie " + session.status + " " + session.headers.get("content-type"));
  const Cookie = session.headers.get("set-cookie").split(";")[0];
  for (let i = 0; i < 2; i++) {
    const res = await fetch(base + "/api/donations", {
      method: "POST",
      redirect: "error",
      headers: { ...headers, Cookie },
      body: JSON.stringify({
        title: `Load test dinner ${email}`,
        mealsTotal: 30,
        weightKg: 15,
        storage: "hot_held",
        tempC: 68,
        packaging: "covered_containers",
        dietary: "veg",
        allergens: [],
        preparedAt: iso(-45),
        useByAt: iso(240),
        pickupFrom: iso(0),
        pickupUntil: iso(120),
        submit: true,
      }),
    });
    if (res.status !== 201) throw Error("Proposal failed " + res.status);
  }
}
