import { useState } from "react";
import { HStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";

export function IftLogo() {
  const [logoAvailable, setLogoAvailable] = useState(true);

  return (
    <HStack gap={1.5} align="center" className="iftLogoLockup">
      {logoAvailable ? (
        <img
          className="iftLogoImage"
          src="/branding/ift-logo-black.avif"
          alt="Inspired Flight Technologies"
          onError={() => setLogoAvailable(false)}
        />
      ) : (
        <span className="iftLogoFallback" aria-label="Inspired Flight Technologies">
          IFT
        </span>
      )}
      <Text as="span" type="display-2" weight="bold">Work Instructions</Text>
    </HStack>
  );
}
