"""Build the single-destination Gold Coast drive network from a Queensland OSM PBF.
Run with uv run --with osmium --with pyroutelib3 scripts/build-drive-tree.py queensland.osm.pbf
Source: https://download.geofabrik.de/australia-oceania/australia/queensland.html
Derived database © OpenStreetMap contributors, ODbL 1.0.
"""
from collections import defaultdict
from heapq import heappop, heappush
from pathlib import Path
import json
import math
import gzip
import logging
import struct
import sys

import osmium
from pyroutelib3.osm import reader, CarProfile, Graph

# Include the urban coastal corridor from Coolangatta to the northern suburbs.
WEST, EAST, SOUTH, NORTH = 153.17, 153.56, -28.205, -27.68
DEST = (-27.9539, 153.4075448)
profile = CarProfile(penalties={
    'motorway': 1, 'trunk': 1.15, 'primary': 1.45, 'secondary': 1.65,
    'tertiary': 1.9, 'residential': 2.5, 'unclassified': 2.5,
    'living_street': 4, 'service': 5,
})
nodes, ways, restrictions, street_nodes = {}, [], [], set()
def features(filename):
    # Run the cheap native filters before materialising Python objects.
    roads = osmium.FileProcessor(filename).with_locations().with_filter(osmium.filter.EntityFilter(osmium.osm.WAY)).with_filter(osmium.filter.KeyFilter('highway'))
    for way in roads:
        first = way.nodes[0].location
        if not (first.valid() and WEST < first.lon < EAST and SOUTH < first.lat < NORTH):
            continue
        tags = dict(way.tags)
        if profile.way_penalty(tags) is None:
            continue
        ids = []
        for pt in way.nodes:
            if not pt.location.valid(): break
            ids.append(pt.ref)
            nodes[pt.ref] = (pt.lat, pt.lon)
        else:
            ways.append(reader.Way(way.id, ids, tags))
            if tags.get('name') == 'Frank Street': street_nodes.update(ids)
    way_ids = {way.id for way in ways}
    for rel in osmium.FileProcessor(filename, osmium.osm.RELATION).with_filter(osmium.filter.TagFilter(('type','restriction'))):
        if any(m.type == 'w' and m.ref in way_ids for m in rel.members):
            members = [reader.RelationMember({'n':'node','w':'way','r':'relation'}[m.type],m.ref,m.role) for m in rel.members]
            restrictions.append(reader.Relation(rel.id, members, dict(rel.tags)))
    yield from (reader.Node(key, pos) for key,pos in nodes.items())
    yield from ways
    yield from restrictions

logging.getLogger('pyroutelib3').setLevel(logging.ERROR)
graph = Graph.from_features(profile, features(sys.argv[1]))
# End on the public approach to the café, rather than a private car-park aisle.
destination = min(street_nodes, key=lambda n: (nodes[n][0]-DEST[0])**2+((nodes[n][1]-DEST[1])*.883)**2)
incoming = defaultdict(list)
for source, neighbours in graph.edges.items():
    for target, cost in neighbours.items():
        incoming[target].append((source,cost))
costs = {destination:0}
next_node = {destination:destination}
queue = [(0,destination)]
while queue:
    cost, current = heappop(queue)
    if cost != costs[current]: continue
    for previous, edge in incoming[current]:
        candidate = cost + edge
        if candidate < costs.get(previous, float('inf')):
            costs[previous] = candidate
            next_node[previous] = current
            heappush(queue, (candidate,previous))
order = sorted(next_node, key=lambda n: graph.nodes[n].position)
indices = {n:i for i,n in enumerate(order)}
rows = bytearray()
for n in order:
    node = graph.nodes[n]
    lat, lon = node.position
    # Negative next indices mark restriction-only nodes, which cannot be origins.
    successor = indices[next_node[n]]
    rows.extend(struct.pack('<iii',round(lat*100000),round(lon*100000),successor if n==node.osm_id else ~successor))
out = Path(__file__).resolve().parents[1]/'public/routes/gold-coast-drives.gz'
out.write_bytes(gzip.compress(rows, compresslevel=9,mtime=0))
print(f'{len(order)} connected points, {len(restrictions)} turn restrictions, destination {nodes[destination]}, {out.stat().st_size:,} bytes')

# Public starting points resolved using Queensland's composite address locator.
examples = [('Southport','10 Marine Parade',-27.97119356,153.41687781),
            ('Main Beach','10 Tedder Avenue',-27.98071557,153.42441449),
            ('Surfers Paradise','50 Cavill Avenue',-28.00203167,153.42673317)]
presets = []
for town, street, lat, lon in examples:
    n = min((n for n in order if n==graph.nodes[n].osm_id), key=lambda n:
            ((nodes[n][0]-lat)**2 + ((nodes[n][1]-lon)*math.cos(math.radians(lat)))**2))
    points = []
    while True:
        points.append([round(v,5) for v in nodes[graph.nodes[n].osm_id]])
        if n == destination: break
        n = next_node[n]
    presets.append(dict(town=town,label=f'{street}, {town}',points=points))
(out.parents[2]/'src/data/nearby-drives.json').write_text(json.dumps(presets,separators=(',',':'))+'\n')
