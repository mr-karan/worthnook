import 'dart:async';
import 'dart:math';

import 'package:maplibre_gl/maplibre_gl.dart';
import 'package:material_ui/material_ui.dart';

import '../core/api.dart';
import '../core/dates.dart';
import '../core/ledger.dart';
import '../core/place.dart';
import '../theme.dart';
import '../widgets.dart';
import 'activity.dart';

/// Maps from openfreemap.org, which needs no account and no key.
String _styleFor(BuildContext context) => 'https://tiles.openfreemap.org/styles/${Theme.brightnessOf(context) == Brightness.dark ? 'dark' : 'positron'}';

/// The server's `reports/places` reply.
extension type _Report(Json json) {
  int get spending => json['spendingCents'] as int;
  int get unplaced => (json['unplaced'] as Json)['spendingCents'] as int;
  List<_Spot> get spots => [for (final spot in (json['places'] as List).cast<Json>()) _Spot(spot)];
}

/// One place on the map, with everything spent within a few steps of it.
extension type _Spot(Json json) implements Place {
  int get spending => json['spendingCents'] as int;
  int get count => json['count'] as int;
  String get title {
    final payee = json['payeeName'] as String?, others = json['payeeCount'] as int;
    return payee == null
        ? label
        : others > 1
        ? '$payee and ${others - 1} more'
        : payee;
  }

  List<Entry> get entries => [for (final entry in (json['transactions'] as List).cast<Json>()) Entry(entry)];
  bool sameAs(_Spot other) => lat == other.lat && lng == other.lng;
}

/// Where the money went, on a map.
class PlacesScreen extends StatefulWidget {
  const PlacesScreen({super.key});

  @override
  State<PlacesScreen> createState() => _PlacesScreenState();
}

class _PlacesScreenState extends State<PlacesScreen> {
  int _days = 90;
  Ledger? _shownFor;
  _Report? _report;
  _Spot? _open;
  String? _problem;
  int _asked = 0;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final ledger = AppScope.of(context).ledger;
    if (ledger == null || ledger == _shownFor) return;
    _shownFor = ledger;
    unawaited(_load());
  }

  Future<void> _load() async {
    final asked = ++_asked;
    final today = _shownFor!.today;
    final start = formatDay(parseDay(today).subtract(Duration(days: _days - 1)));
    try {
      final report = _Report(await AppScope.read(context).api.get('reports/places', {'startDate': start, 'endDate': today}));
      if (!mounted || asked != _asked) return;
      setState(() {
        _report = report;
        _problem = null;
        if (_open case final open?) _open = report.spots.where(open.sameAs).firstOrNull;
      });
    } on ApiException catch (error) {
      if (mounted && asked == _asked) setState(() => _problem = error.message);
    }
  }

  @override
  Widget build(BuildContext context) {
    final state = AppScope.of(context);
    final ledger = state.ledger;
    if (ledger == null) return const Scaffold();
    final report = _report;
    final spots = report?.spots ?? const <_Spot>[];
    final open = _open;
    return PopScope(
      canPop: open == null,
      onPopInvokedWithResult: (popped, _) {
        if (!popped) setState(() => _open = null);
      },
      child: Scaffold(
        appBar: AppBar(title: const Text('Places')),
        body: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
              child: SizedBox(
                width: double.infinity,
                child: SegmentedButton<int>(
                  showSelectedIcon: false,
                  segments: const [
                    ButtonSegment(value: 30, label: Text('30 days')),
                    ButtonSegment(value: 90, label: Text('90 days')),
                    ButtonSegment(value: 365, label: Text('Year')),
                  ],
                  selected: {_days},
                  onSelectionChanged: (value) {
                    setState(() {
                      _days = value.first;
                      _open = null;
                    });
                    unawaited(_load());
                  },
                ),
              ),
            ),
            if (_problem case final problem?)
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
                child: Problem(
                  problem,
                  action: TextButton(onPressed: _load, child: const Text('Try again')),
                ),
              ),
            if (report == null)
              Expanded(child: Center(child: _problem == null ? const CircularProgressIndicator() : null))
            else if (spots.isEmpty)
              Expanded(child: _NoPlaces(saving: state.places))
            else ...[
              Expanded(
                flex: 6,
                child: _SpendingMap(
                  // The colors and the style are set once, so another look needs another map.
                  key: ValueKey(Theme.brightnessOf(context)),
                  spots: spots,
                  open: open,
                  onOpen: (spot) => setState(() => _open = spot),
                ),
              ),
              Expanded(
                flex: 5,
                child: ListView(
                  key: ValueKey((open?.lat, open?.lng)),
                  padding: EdgeInsets.fromLTRB(16, 16, 16, 16 + MediaQuery.paddingOf(context).bottom),
                  children: open == null ? _list(ledger, report, spots) : _detail(ledger, open),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }

  List<Widget> _list(Ledger ledger, _Report report, List<_Spot> spots) => [
    _Heading('${ledger.money.format(report.spending)} at ${spots.length} ${spots.length == 1 ? 'place' : 'places'}'),
    if (report.unplaced > 0)
      Padding(
        padding: const EdgeInsets.fromLTRB(4, 4, 4, 0),
        child: Text('${ledger.money.format(report.unplaced)} more has no place.', style: text(15, color: context.tones.quiet)),
      ),
    const SizedBox(height: 12),
    Surface(
      children: ruled([
        for (final spot in spots)
          ListTile(
            leading: BrandMark(spot.title, icon: Icons.place_outlined),
            title: Text(spot.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: text(16, weight: 600)),
            subtitle: Text(
              [if (spot.json['name'] != null) spot.label, spot.count == 1 ? 'Once' : '${spot.count} times'].join(' · '),
              style: text(14, color: context.tones.quiet),
            ),
            trailing: Text(ledger.money.format(spot.spending), style: text(16, weight: 600)),
            onTap: () => setState(() => _open = spot),
          ),
      ]),
    ),
  ];

  List<Widget> _detail(Ledger ledger, _Spot open) => [
    Row(
      children: [
        IconButton(tooltip: 'All places', icon: const Icon(Icons.arrow_back), onPressed: () => setState(() => _open = null)),
        Expanded(child: _Heading(open.title)),
        Text(ledger.money.format(open.spending), style: text(17, weight: 700)),
        const SizedBox(width: 4),
      ],
    ),
    const SizedBox(height: 12),
    Surface(children: ruled([for (final entry in open.entries) EntryRow(ListRow(entry), ledger, showDay: true)])),
  ];
}

class _Heading extends StatelessWidget {
  const _Heading(this.title);
  final String title;

  @override
  Widget build(BuildContext context) => Semantics(
    header: true,
    child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 4),
      child: Text(title, style: display(20, color: context.tones.ink)),
    ),
  );
}

class _NoPlaces extends StatefulWidget {
  const _NoPlaces({required this.saving});
  final bool saving;

  @override
  State<_NoPlaces> createState() => _NoPlacesState();
}

class _NoPlacesState extends State<_NoPlaces> {
  bool _busy = false;
  String? _problem;

  Future<void> _start() async {
    setState(() => _busy = true);
    try {
      await startSavingPlaces(AppScope.read(context));
    } on ApiException catch (error) {
      if (mounted) setState(() => _problem = error.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Center(
    child: SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: Column(
        children: [
          const RoundIcon(Icons.map_outlined),
          const SizedBox(height: 16),
          Text(
            'See where your money goes',
            textAlign: TextAlign.center,
            style: display(24, color: context.tones.ink),
          ),
          const SizedBox(height: 8),
          Text(
            widget.saving ? 'The next expense you log today shows up here.' : PlacesSwitch.what,
            textAlign: TextAlign.center,
            style: text(16, color: context.tones.quiet),
          ),
          if (!widget.saving) ...[
            const SizedBox(height: 20),
            if (_problem case final problem?) Padding(padding: const EdgeInsets.only(bottom: 12), child: Problem(problem)),
            BusyButton(label: 'Save where I spend', busy: _busy, onPressed: _start),
          ],
        ],
      ),
    ),
  );
}

class PlacesSwitch extends StatefulWidget {
  const PlacesSwitch({super.key});

  static const what = 'Adds where you are to an expense you log today. Your household sees it, and so do the agents and apps that may read your transactions.';

  @override
  State<PlacesSwitch> createState() => _PlacesSwitchState();
}

class _PlacesSwitchState extends State<PlacesSwitch> {
  bool _busy = false;

  Future<void> _set(bool on) async {
    final state = AppScope.read(context);
    final messenger = ScaffoldMessenger.of(context);
    if (!on) return state.setPlaces(false);
    setState(() => _busy = true);
    try {
      await startSavingPlaces(state);
    } on ApiException catch (error) {
      say(messenger, error.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => SwitchListTile(
    key: const Key('save-places'),
    value: AppScope.of(context).places,
    onChanged: _busy ? null : _set,
    title: Text('Save where I spend', style: text(16, weight: 500)),
    subtitle: Text(PlacesSwitch.what, style: text(14, color: context.tones.quiet)),
  );
}

class _SpendingMap extends StatefulWidget {
  const _SpendingMap({super.key, required this.spots, required this.open, required this.onOpen});
  final List<_Spot> spots;
  final _Spot? open;
  final ValueChanged<_Spot?> onOpen;

  @override
  State<_SpendingMap> createState() => _SpendingMapState();
}

class _SpendingMapState extends State<_SpendingMap> {
  static const _source = 'spending';
  MapLibreMapController? _map;
  bool _ready = false;

  @override
  void didUpdateWidget(_SpendingMap old) {
    super.didUpdateWidget(old);
    if (!_ready) return;
    unawaited(_map!.setGeoJsonSource(_source, _points()));
    final open = widget.open;
    if (open != null && (old.open == null || !open.sameAs(old.open!))) {
      unawaited(_map!.animateCamera(CameraUpdate.newLatLngZoom(LatLng(open.lat, open.lng), 15)));
    } else if (open == null && (old.open != null || old.spots.length != widget.spots.length)) {
      unawaited(_map!.animateCamera(_everything()));
    }
  }

  /// A circle's area follows the money, so twice the spending looks like twice as much.
  Json _points() {
    final most = widget.spots.fold(1, (most, spot) => max(most, spot.spending));
    return {
      'type': 'FeatureCollection',
      'features': [
        for (final (index, spot) in widget.spots.indexed)
          {
            'type': 'Feature',
            'id': index,
            'geometry': {
              'type': 'Point',
              'coordinates': [spot.lng, spot.lat],
            },
            'properties': {
              'size': 6 + 18 * sqrt(max(0, spot.spending) / most),
              'title': spot.title,
              'open': widget.open != null && spot.sameAs(widget.open!),
              'order': -index,
            },
          },
      ],
    };
  }

  CameraUpdate _everything() {
    final spots = widget.spots;
    final south = spots.map((spot) => spot.lat).reduce(min), north = spots.map((spot) => spot.lat).reduce(max);
    final west = spots.map((spot) => spot.lng).reduce(min), east = spots.map((spot) => spot.lng).reduce(max);
    // Shops in one street would zoom in until no street name is left.
    if (north - south < 0.005 && east - west < 0.005) return CameraUpdate.newLatLngZoom(LatLng((north + south) / 2, (east + west) / 2), 14);
    return CameraUpdate.newLatLngBounds(LatLngBounds(southwest: LatLng(south, west), northeast: LatLng(north, east)), left: 48, top: 48, right: 48, bottom: 48);
  }

  Future<void> _draw() async {
    final map = _map!, tones = context.tones;
    String hex(Color color) => '#${(color.toARGB32() & 0xffffff).toRadixString(16).padLeft(6, '0')}';
    await map.addGeoJsonSource(_source, _points());
    await map.addCircleLayer(
      _source,
      'circles',
      CircleLayerProperties(
        circleRadius: const ['get', 'size'],
        circleColor: hex(tones.primary),
        circleOpacity: const [
          'case',
          ['get', 'open'],
          0.75,
          0.4,
        ],
        circleStrokeColor: hex(tones.primary),
        circleStrokeWidth: 1.5,
      ),
    );
    await map.addSymbolLayer(
      _source,
      'names',
      SymbolLayerProperties(
        textField: const ['get', 'title'],
        textFont: const ['Noto Sans Bold'],
        textSize: 12,
        textColor: hex(tones.ink),
        textHaloColor: hex(tones.card),
        textHaloWidth: 1.5,
        textVariableAnchor: const ['top', 'bottom', 'left', 'right'],
        // Measured in letters of 12 points, so a name sits just outside its circle.
        textRadialOffset: const [
          '/',
          [
            '+',
            ['get', 'size'],
            4,
          ],
          12,
        ],
        // Where names collide, the place with more spending keeps its name.
        symbolSortKey: const [
          '-',
          0,
          ['get', 'order'],
        ],
      ),
      enableInteraction: false,
    );
    if (!mounted) return;
    _ready = true;
    await map.moveCamera(_everything());
  }

  @override
  Widget build(BuildContext context) => Semantics(
    label: 'Map of where you spent. The same places are listed below.',
    child: MapLibreMap(
      styleString: _styleFor(context),
      initialCameraPosition: CameraPosition(target: LatLng(widget.spots.first.lat, widget.spots.first.lng), zoom: 11),
      onMapCreated: (map) {
        _map = map;
        map.onFeatureTapped.add((_, _, id, _, _) {
          final index = int.tryParse(id);
          if (index != null && index < widget.spots.length) widget.onOpen(widget.spots[index]);
        });
      },
      onStyleLoadedCallback: _draw,
      onMapClick: (_, _) => widget.onOpen(null),
      rotateGesturesEnabled: false,
      tiltGesturesEnabled: false,
    ),
  );
}

/// What they chose: a place, or none.
class PlaceChoice {
  const PlaceChoice(this.place);
  final Place? place;
}

/// Puts an expense on the map, by moving the map under a pin.
class PlacePicker extends StatefulWidget {
  const PlacePicker({super.key, this.place, this.near});
  final Place? place;

  /// Where to start when it has no place yet.
  final Place? near;

  static Future<PlaceChoice?> open(BuildContext context, {Place? place, Place? near}) => Navigator.of(context).push(
    MaterialPageRoute<PlaceChoice>(
      fullscreenDialog: true,
      builder: (_) => PlacePicker(place: place, near: near),
    ),
  );

  @override
  State<PlacePicker> createState() => _PlacePickerState();
}

class _PlacePickerState extends State<PlacePicker> {
  MapLibreMapController? _map;
  bool _busy = false;

  Future<void> _use() async {
    final at = _map?.cameraPosition?.target;
    if (at == null) return;
    setState(() => _busy = true);
    final place = await placeAt(at.latitude, at.longitude);
    if (mounted) Navigator.pop(context, PlaceChoice(place));
  }

  Future<void> _here() async {
    setState(() => _busy = true);
    final messenger = ScaffoldMessenger.of(context);
    final here = await findPlace();
    if (!mounted) return;
    setState(() => _busy = false);
    if (here == null) return say(messenger, 'Your phone can’t tell where it is right now.');
    await _map?.animateCamera(CameraUpdate.newLatLngZoom(LatLng(here.lat, here.lng), 16));
  }

  @override
  Widget build(BuildContext context) {
    final start = widget.place ?? widget.near;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Where was it?'),
        actions: [if (widget.place != null) TextButton(onPressed: () => Navigator.pop(context, const PlaceChoice(null)), child: const Text('Remove'))],
      ),
      body: Column(
        children: [
          Expanded(
            child: Stack(
              alignment: Alignment.center,
              children: [
                MapLibreMap(
                  styleString: _styleFor(context),
                  initialCameraPosition: start == null
                      ? const CameraPosition(target: LatLng(20, 30), zoom: 1)
                      : CameraPosition(target: LatLng(start.lat, start.lng), zoom: 16),
                  trackCameraPosition: true,
                  onMapCreated: (map) => _map = map,
                  rotateGesturesEnabled: false,
                  tiltGesturesEnabled: false,
                ),
                // The tip of the pin, not its middle, is on the spot.
                IgnorePointer(
                  child: Padding(
                    padding: const EdgeInsets.only(bottom: 44),
                    child: Icon(Icons.place, size: 48, color: context.tones.danger),
                  ),
                ),
                if (AppScope.of(context).places)
                  Positioned(
                    right: 12,
                    top: 12,
                    child: IconButton.filledTonal(tooltip: 'Where I am', icon: const Icon(Icons.my_location), onPressed: _busy ? null : _here),
                  ),
              ],
            ),
          ),
          Padding(
            padding: EdgeInsets.fromLTRB(20, 12, 20, 12 + MediaQuery.paddingOf(context).bottom),
            child: BusyButton(label: 'Use this place', busy: _busy, onPressed: _use),
          ),
        ],
      ),
    );
  }
}
