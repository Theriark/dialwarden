// The glyph of each game on the fleet cards, by pack id, so a wall of
// servers tells its games apart at a glance (shell review, 9 Dec: every
// card had the same gamepad). Plain line icons in the app's own style, never
// a game's logo; a pack this build doesn't know keeps the gamepad.
import {
  Axe,
  Biohazard,
  Bone,
  CloudFog,
  Gamepad2,
  Moon,
  PawPrint,
  Pickaxe,
} from "lucide-react";

export function GameGlyph({
  packId,
  className,
}: {
  packId: string;
  className?: string | undefined;
}) {
  const props = { className, "aria-hidden": true, "data-glyph": packId };
  switch (packId) {
    case "palworld":
      return <PawPrint {...props} />;
    case "valheim":
      return <Axe {...props} />;
    case "enshrouded":
      return <CloudFog {...props} />;
    case "7dtd":
      return <Moon {...props} />;
    case "ark-sa":
      return <Bone {...props} />;
    case "pzomboid":
      return <Biohazard {...props} />;
    case "rust":
      return <Pickaxe {...props} />;
    default:
      return <Gamepad2 {...props} data-glyph="other" />;
  }
}
