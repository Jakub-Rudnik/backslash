import { COLLAB_REVOKE_CHANNEL } from "@backslash/shared";
import type { Valkey } from "iovalkey";

export type ProjectEvents = {
  accessChanged(projectId: string): Promise<void>;
};

export function valkeyEvents(valkey: Valkey): ProjectEvents {
  return {
    accessChanged: async (projectId) => {
      await valkey.publish(COLLAB_REVOKE_CHANNEL, projectId);
    },
  };
}
