"use client";
import { useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { MapPin, ChevronDown, ArrowRight, ArrowUpRight, Clock3, Map as MapIcon } from "lucide-react";
import { NCR_AREAS } from "@/lib/areas";
import { foods } from "@/lib/food";
import { useLang, T } from "@/components/Language";

export default function FoodHome({ children }) {
  const [area, setArea] = useState("");
  const hi = useLang() === "hi";
  const report = (food = "") => {
    const q = new URLSearchParams();
    if (area) q.set("area", area);
    if (food) q.set("food", food);
    return q.size ? "/report?" + q : "/report";
  };
  const paths = [
    [
      "donor",
      "hero-feast",
      "Share surplus",
      "भोजन दान करें",
      "Restaurants, events & kitchens",
      "रेस्तरां, समारोह और रसोई",
    ],
    ["ngo", "shelter-meal", "Receive meals", "भोजन प्राप्त करें", "NGOs & shelters", "एनजीओ और आश्रय गृह"],
    ["volunteer", "volunteer-rescue", "Deliver food", "भोजन पहुँचाएँ", "Volunteer for pickups", "स्वयंसेवक बनें"],
  ];
  return (
    <>
      <div className="market">
        <div className="market-photo">{children}</div>
        <div className="market-wrap">
          <div className="market-copy">
            \n{" "}
            <div className="market-kicker">
              <span className="market-kicker-dot" /> FOOD RESCUE, MADE SIMPLE
            </div>
            <Link className="market-location" href="/map">
              <MapIcon size={17} />
              Greater Noida &amp; Delhi NCR <ArrowUpRight size={16} />
            </Link>
            <h1>
              <T>Good food deserves</T>
              <br />
              <T>another table.</T>
            </h1>
            <p>
              {hi
                ? "बचा हुआ भोजन साझा करें। आस-पास की संस्थाएँ और स्वयंसेवक इसे ज़रूरतमंदों तक पहुँचाएँगे।"
                : "Share extra meals with nearby shelters. Local volunteers help get the food there."}
            </p>
            <div className="pickup-bar">
              <label>
                <MapPin size={22} />
                <select
                  value={area}
                  onChange={(e) => setArea(e.target.value)}
                  aria-label={hi ? "पिकअप इलाका" : "Pickup area"}
                >
                  <option value="">{hi ? "पिकअप इलाका चुनें" : "Choose pickup area"}</option>
                  {[...new Set(NCR_AREAS.map((a) => a.city))].map((city) => (
                    <optgroup label={city} key={city}>
                      {NCR_AREAS.filter((a) => a.city === city).map((a) => (
                        <option value={a.name} key={a.name}>
                          {a.name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                <ChevronDown size={18} />
              </label>
              <Link href={report()}>
                <T>Report surplus food</T> <ArrowRight size={19} />
              </Link>
            </div>
            <div className="market-links">
              <Link href="/demo">
                <Clock3 size={17} />
                {hi ? "रात 10 बजे का शादी का डेमो देखें" : "Try the 10 PM wedding rescue"} <ArrowRight size={16} />
              </Link>
            </div>
          </div>
        </div>
      </div>
      <div className="market-wrap explore">
        <section>
          <h2>{hi ? "आप क्या साझा करना चाहते हैं?" : "What can you share?"}</h2>
          <div className="dish-list">
            {foods.map(([label, img, hindi]) => (
              <Link key={img} href={report(img)}>
                <Image
                  sizes="(max-width:760px) 21vw, 120px"
                  width={132}
                  height={132}
                  alt=""
                  src={"/images/" + img + ".webp"}
                />
                {hi ? hindi : label}
              </Link>
            ))}
          </div>
        </section>
        <section>
          <h2>{hi ? "अन्नसेतु से जुड़ें" : "Get involved"}</h2>
          <div className="path-grid">
            {paths.map(([role, img, en, hindi, sub, subHi]) => (
              <Link key={role} href={"/register?role=" + role}>
                <Image width={420} height={175} src={"/images/" + img + ".jpg"} alt="" />
                <div>
                  <strong>{hi ? hindi : en}</strong>
                  <span>{hi ? subHi : sub}</span>
                  <ArrowRight />
                </div>
              </Link>
            ))}
          </div>
        </section>
      </div>
    </>
  );
}
