// A section of the old one-page guide, such as /docs/#hosting, is now a link with that id on the start page.
const moved = location.hash && document.getElementById(location.hash.slice(1));
if (moved && moved.matches("a")) location.replace(moved.href);
