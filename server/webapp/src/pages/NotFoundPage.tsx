import { useNavigate } from "react-router";
import { Link } from "react-router";

import { useDocumentTitle } from "@/components/shell/documentTitle";
import { Button, buttonVariants } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { useSignedIn } from "@/hooks/useSession";

/** An unknown address stays on screen so the person can correct it. */
export function NotFoundPage() {
  useDocumentTitle("Page not found");
  const pathname = window.location.pathname;
  const navigate = useNavigate();
  const signedIn = useSignedIn();
  return (
    <main id="main-content" className="mx-auto flex w-full max-w-5xl flex-1 items-center px-4 py-16 sm:px-8">
      <Empty className="w-full">
        <EmptyHeader>
          <EmptyTitle><h1>Page not found</h1></EmptyTitle>
          <EmptyDescription>
            There is no page at <code className="font-mono text-foreground">{pathname}</code>.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent className="flex-row justify-center">
          <Button variant="outline" onClick={() => navigate(-1)}>Back</Button>
          <Link to={signedIn ? "/transactions" : "/"} className={buttonVariants()}>
            {signedIn ? "Open Activity" : "Home"}
          </Link>
        </EmptyContent>
      </Empty>
    </main>
  );
}
