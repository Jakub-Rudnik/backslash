# backslash

A self-hosted LaTeX editor in the browser: people write a project together in real time, compile it to a PDF and share it.

## Language

### Projects and files

**Project**:
A set of files and folders, owned by one user, that make one document: a LaTeX project or a Markdown project.
_Avoid_: document, workspace, repo

**Project type**:
Whether a project is a LaTeX project, compiled on the server into a PDF, or a Markdown project, rendered in the browser; chosen when the project is created and never changed.
_Avoid_: kind, mode, template

**File**:
An item in a project, identified by its path: either a text file or an uploaded file.
_Avoid_: document, source

**Text file**:
A file whose content members edit in the editor, together and in real time.
_Avoid_: source file, document

**Uploaded file**:
A file added from the user's disk, such as an image, PDF or font; it can be replaced but not edited in the editor.
_Avoid_: blob, attachment, asset

**Folder**:
A named group of files inside a project; it may be empty.
_Avoid_: directory

**Path**:
Where a file or folder sits in a project, relative to the project root.

**Image folder**:
The folder that images pasted or dropped into the editor go to: `img/` unless a member picks another; it is the same for every member of the project.
_Avoid_: assets folder, uploads folder

**Main file**:
The file a project's document starts from: a `.tex` file a compile starts from, or the `.md` file a Markdown project opens with; each project has exactly one.
_Avoid_: root file, entry point, main document

**Outline**:
The headings of a project's document, in reading order: in a LaTeX project, parts down to subsubsections in the main file and the files it includes; in a Markdown project, the `#` headings of the file in the rendered view.
_Avoid_: table of contents, TOC, structure

### Editor

**Tab**:
A file a member has open in the editor; their tabs are private to them and kept on their device.
_Avoid_: open file, editor tab

**Preview tab**:
A tab that the next file opened takes over, until the member edits the file or keeps the tab open; a member has at most one.
_Avoid_: temporary tab, italic tab

### Rendering Markdown

**Rendered view**:
A Markdown file shown formatted next to the editor, made in each member's browser and updated as anyone types.
_Avoid_: preview, render, live preview

**Style**:
How a Markdown project's rendered views and exports look: a built-in style, with the project's style sheet on top when it has one; the same for every member.
_Avoid_: theme, look, skin

**Style sheet**:
A `.css` text file of a Markdown project, chosen to restyle its rendered views and exports.
_Avoid_: custom CSS, stylesheet, theme file

**Export**:
A PDF a member makes from a rendered view and saves to their device; unlike the PDF of a LaTeX project, it isn't kept in the project.
_Avoid_: print, download, PDF

### Compiling

**Compile**:
One run of LaTeX over a LaTeX project's files, started by a member, that ends with an outcome and a log.
_Avoid_: build, render

**Outcome**:
How a compile ended: succeeded (a PDF was made), error (LaTeX reported errors), timed out, or failed (the compiler crashed).
_Avoid_: status, result

**Compile error**:
A problem LaTeX reported, with the file and line it points to when it points into the project.
_Avoid_: diagnostic, problem

**Log**:
The full text LaTeX printed during a compile.

**PDF**:
The output of a LaTeX project's last successful compile, the one every member sees; a later compile that fails leaves it in place.
_Avoid_: output, preview, build

**SyncTeX map**:
A file LaTeX writes next to the PDF that links spots on its pages to the file lines that produced them; double-clicking the PDF opens that line, and the editor's menu shows a line's spot in the PDF.

### Access and sharing

**Member**:
A user who has a role in a project.
_Avoid_: collaborator, participant

**Role**:
What a member may do in a project: owner, editor or viewer.
_Avoid_: permission, access level

**Owner**:
The one member a project belongs to; only they manage its members and invite links, rename it or delete it.

**Editor**:
A member who can change the project's files.

**Viewer**:
A member who can read the files, compile and see the PDF, but change no file.

**Invite link**:
A link that makes whoever opens it a member with a set role, until it expires or is revoked.
_Avoid_: share link, invitation, token

### Accounts and administration

**User**:
A person signed in to this server.
_Avoid_: account, customer

**Sign-in method**:
A way a user signs in: with a password or with GitHub.
_Avoid_: account, provider, login

**Access token**:
A revocable bearer token a user creates so an agent can connect to backslash over MCP, restricted to chosen scopes and optionally specific projects.
_Avoid_: API key, PAT

**Agent**:
An external AI tool or client acting on a user's behalf over MCP using an access token.

**Admin**:
A user who manages the other users and sees server-wide statistics, but not project content.
_Avoid_: superuser, moderator

**Preference**:
A choice a user makes about how the app looks and behaves for them, such as the theme or preview tabs; it follows them to every device.
_Avoid_: user setting, option

**Banned user**:
A user an admin has blocked from signing in.
_Avoid_: suspended, disabled

**Limit**:
The most projects a user may own, or the most storage they may use; an admin can set it per user, else the server default applies.
_Avoid_: quota, cap

**Storage**:
The total size of the uploaded files in the projects a user owns, each file counted once.
_Avoid_: disk usage, space
