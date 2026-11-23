// Plugin registration, equivalent to the template powerbi-visuals-tools generates.
import { Visual } from "./visual";

declare const __PLUGIN_NAME__: string;
declare const __DISPLAY_NAME__: string;
declare const __API_VERSION__: string;

const powerbi: any = (window as any)["powerbi"];
const plugin = {
  name: __PLUGIN_NAME__,
  displayName: __DISPLAY_NAME__,
  class: "Visual",
  apiVersion: __API_VERSION__,
  create: (options: any) => {
    if (Visual) return new Visual(options);
    throw "Visual instance not found";
  },
  createModalDialog: (_dialogId: string, _options: any, _initialState: object) => undefined,
  custom: true,
};
if (typeof powerbi !== "undefined") {
  powerbi.visuals = powerbi.visuals || {};
  powerbi.visuals.plugins = powerbi.visuals.plugins || {};
  powerbi.visuals.plugins[__PLUGIN_NAME__] = plugin;
}
export { Visual };
export default plugin;
