// A tiny label in the corner showing which build of the app this device is running.
// Compare it on two devices: if the codes match, both run the same version.
function VersionTag() {
  const script = document.querySelector('script[type="module"][src*="/assets/"]');
  if (!script) return null; // not shown while developing

  const name = new URL(script.src).pathname.split("/").pop().replace(/\.js$/, "").replace(/^index-/, "");

  return (
    <div className="pointer-events-none fixed bottom-1 left-2 z-10 text-[10px] text-gray-400 print:hidden">
      Build {name}
    </div>
  );
}

export default VersionTag;
