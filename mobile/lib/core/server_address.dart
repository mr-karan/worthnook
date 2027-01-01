/// Turns what somebody types or pastes into the address of a server.
///
/// `budget.example.com`, `https://budget.example.com/app/login` and `192.168.1.5:8787` all work. Plain HTTP is only for a
/// home network, because the password and every figure would cross the internet readable.
List<Uri> addressesToTry(String typed) {
  var text = typed.trim();
  if (text.isEmpty) throw const FormatException('Enter the address you open Worthnook at.');
  final hasScheme = RegExp(r'^[a-zA-Z][a-zA-Z0-9+.-]*://').hasMatch(text);
  if (!hasScheme) text = 'https://$text';
  final uri = Uri.tryParse(text);
  if (uri == null || uri.host.isEmpty || !(uri.isScheme('https') || uri.isScheme('http')) || uri.userInfo.isNotEmpty) {
    throw const FormatException('That is not a web address. It looks like budget.example.com.');
  }
  final secure = Uri(scheme: 'https', host: uri.host, port: uri.hasPort ? uri.port : null);
  final plain = Uri(scheme: 'http', host: uri.host, port: uri.hasPort ? uri.port : null);
  if (uri.isScheme('http')) {
    if (!isHomeNetwork(uri.host)) {
      throw const FormatException('This address is not encrypted. Use one that starts with https://.');
    }
    return [plain];
  }
  return [secure, if (!hasScheme && isHomeNetwork(uri.host)) plain];
}

/// Hosts that are only reachable from the same machine, home network or Tailscale.
bool isHomeNetwork(String host) {
  if (host == 'localhost' || host.endsWith('.local') || host.endsWith('.lan') || host.endsWith('.home.arpa') || host == '::1') return true;
  final parts = host.split('.').map(int.tryParse).toList();
  if (parts.length != 4 || parts.any((part) => part == null || part < 0 || part > 255)) return !host.contains('.') && !host.contains(':');
  final a = parts[0]!, b = parts[1]!;
  return a == 127 || a == 10 || (a == 192 && b == 168) || (a == 172 && b >= 16 && b < 32) || (a == 100 && b >= 64 && b < 128) || (a == 169 && b == 254);
}
