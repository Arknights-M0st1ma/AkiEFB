// X-Plane 12 global plug-in. Only the five lifecycle exports are needed.
// https://developer.x-plane.com/article/building-and-installing-plugins/
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <strsafe.h>

extern IMAGE_DOS_HEADER __ImageBase;
#define EXPORT __declspec(dllexport)

static BOOL launchBridge(void)
{
    WCHAR path[1024], bridge[1024], command[1100];
    WCHAR *name;
    DWORD length;
    STARTUPINFOW startup = { 0 };
    PROCESS_INFORMATION process = { 0 };

    length = GetModuleFileNameW((HMODULE)&__ImageBase, path, ARRAYSIZE(path));
    if (!length || length >= ARRAYSIZE(path)) return FALSE;
    name = wcsrchr(path, L'\\');
    if (!name || FAILED(StringCchCopyW(name + 1, ARRAYSIZE(path) - (name + 1 - path), L"Bridge.ini")))
        return FALSE;

    length = GetPrivateProfileStringW(L"AkiEFB", L"Bridge", L"", bridge, ARRAYSIZE(bridge), path);
    if (length < 3 || length >= ARRAYSIZE(bridge) - 1 || bridge[1] != L':' || bridge[2] != L'\\')
        return FALSE;
    name = wcsrchr(bridge, L'\\');
    if (lstrcmpiW(name + 1, L"AkiEFBBridge.exe") || wcschr(bridge, L'"')) return FALSE;
    if (FAILED(StringCchPrintfW(command, ARRAYSIZE(command),
            L"\"%s\" --autostart --minimized --xplane", bridge))) return FALSE;

    // Use the exact executable as the application, never a shell or a search path.
    if (FAILED(StringCchCopyNW(path, ARRAYSIZE(path), bridge, name + 1 - bridge))) return FALSE;
    startup.cb = sizeof(startup);
    if (!CreateProcessW(bridge, command, NULL, NULL, FALSE, 0, NULL, path, &startup, &process))
        return FALSE;
    CloseHandle(process.hThread);
    CloseHandle(process.hProcess);
    return TRUE;
}

EXPORT int XPluginStart(char *name, char *signature, char *description)
{
    StringCchCopyA(name, 256, "AkiEFB Bridge");
    StringCchCopyA(signature, 256, "akiefb.bridge.autostart");
    StringCchCopyA(description, 256, "Starts AkiEFB Bridge in the Windows tray when X-Plane starts.");
    return 1;
}

// Respect X-Plane's disabled plug-ins and safe mode. Never wait for Bridge.
EXPORT int XPluginEnable(void)
{
    static BOOL launched;
    if (!launched) launched = launchBridge();
    return launched;
}

EXPORT void XPluginDisable(void) {}
EXPORT void XPluginStop(void) {}
EXPORT void XPluginReceiveMessage(int from, int message, void *parameter)
{
    (void)from;
    (void)message;
    (void)parameter;
}
