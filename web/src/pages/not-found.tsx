import { Link, useRouteError } from "react-router";
import { buttonLook } from "@/ui/look";
import { Empty } from "@/ui/empty";

/** Unknown addresses, and any page that fails to draw. */
export default function NotFound() {
  const failed = useRouteError();
  return (
    <Empty title={failed ? "This page could not be shown" : "There is no page here"} action={<Link to="/app" className={buttonLook("primary")}>Go to the overview</Link>}>
      {failed ? "Reload to try again." : "The address may be old or mistyped."}
    </Empty>
  );
}
