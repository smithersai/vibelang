import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as runtime from "vibelang-runtime/internal";
const Delivery = Data.taggedEnum();
function describe(delivery) {
    {
        let $mh4_0 = 0, $mg4_0 = false, $mv4_0;
        const $match3 = delivery;
        {
            if ((typeof $match3 === "function" || typeof $match3 === "object") &&
                $match3
                    !== null &&
                ($mh4_0 === 2 || ($mh4_0 === 0 && ($mh4_0 = "_tag" in $match3 ? 2 : 1) === 2)) &&
                ($mg4_0 ? $mv4_0 : ($mv4_0 = $match3._tag, $mg4_0 = true, $mv4_0)) === "Waiting") {
                return "waiting";
            }
        }
        {
            {
                runtime.$assertMatch((typeof $match3 === "function" || typeof $match3 === "object") &&
                    $match3
                        !== null &&
                    ($mh4_0 === 2 || ($mh4_0 === 0 && ($mh4_0 = "_tag" in $match3 ? 2 : 1) === 2)) &&
                    ($mg4_0 ? $mv4_0 : ($mv4_0 = $match3._tag, $mg4_0 = true, $mv4_0)) === "Sent" &&
                    "tracking" in $match3, $match3);
                let tracking = $match3.tracking;
                return tracking;
            }
        }
    }
}
function isSent(value) {
    return ($is6 => {
        return (typeof $is6 === "function" || typeof $is6 === "object") && $is6 !== null && "_tag" in $is6 && $is6._tag === "Sent";
    })(value);
}
export function main() {
    return Effect.sync({ main: () => { return [describe(Delivery.Waiting()), describe(Delivery.Sent({ tracking: "parcel-8" })), isSent(Delivery.Sent({ tracking: "x" })), isSent({ tracking: "x" })]; } }.main);
}
