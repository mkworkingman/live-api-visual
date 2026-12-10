import Globe from "./Globe";

export default function Home() {
  return (
    <main className="relative h-dvh bg-black">
      <Globe />
      <a
        href="https://www.solarsystemscope.com/textures/"
        className="absolute bottom-2 right-3 text-xs text-white/50"
      >
        Earth texture: Solar System Scope (CC BY 4.0)
      </a>
    </main>
  );
}
