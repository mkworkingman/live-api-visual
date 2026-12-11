import Globe from "./Globe";
import PlanesHud from "./PlanesHud";

export default function Home() {
  return (
    <main className="relative h-dvh bg-black">
      <Globe />
      <PlanesHud />
      <a
        href="https://www.solarsystemscope.com/textures/"
        className="absolute bottom-2 right-3 text-xs text-white/50"
      >
        Earth texture: Solar System Scope (CC BY 4.0)
      </a>
      <a
        href="https://earthdata.nasa.gov/gibs"
        className="absolute bottom-6 right-3 text-xs text-white/50"
      >
        Close-up imagery: NASA GIBS (Blue Marble)
      </a>
      <p className="absolute bottom-10 right-3 text-xs text-white/50">
        Planes: OpenSky Network, adsb.lol
      </p>
    </main>
  );
}
