/** The privileged network service TUN mode needs, as the native side reports it. */
export type TunStatus = {
  ready: boolean;
  running: boolean;
  outdated: boolean;
  message: string;
};
